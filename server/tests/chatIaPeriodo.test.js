// server/tests/chatIaPeriodo.test.js
//
// Helper puro de datas do Chat de IA + bloco de período do prompt de sistema.
// Datas fixas: 2026-12-03 (quinta), 2026-01-01 (virada de ano), 2026-03-01
// (domingo, fevereiro de 28 dias antes) e 2028-03-01 (bissexto). Sem banco,
// sem rede.

const assert = require("assert");

const periodo = require("../services/chatIa/periodo");
const { montarPromptSistema } = require("../services/chatIa/promptSistema");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }
const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const QUINTA = "2026-12-03";
const VIRADA = "2026-01-01";
const MARCO = "2026-03-01";
const BISSEXTO = "2028-03-01";

function run() {
  // fuso
  {
    ok("hojeSaoPaulo usa o fuso de São Paulo", periodo.hojeSaoPaulo(new Date("2026-12-04T02:30:00Z")) === "2026-12-03");
    ok("hojeSaoPaulo em dia cheio", periodo.hojeSaoPaulo(new Date("2026-12-03T15:00:00Z")) === "2026-12-03");
  }

  // parseDia / aritmética
  {
    ok("parseDia aceita data válida", periodo.parseDia("2026-12-03") === Date.UTC(2026, 11, 3));
    ok("parseDia rejeita 2026-02-30", periodo.parseDia("2026-02-30") === null);
    ok("parseDia rejeita formato inválido", periodo.parseDia("03/12/2026") === null && periodo.parseDia("2026-12-3") === null);
    ok("somarDias atravessa a virada do ano", periodo.somarDias("2026-01-01", -1) === "2025-12-31");
    ok("diasInclusivos conta as duas pontas", periodo.diasInclusivos("2026-12-01", "2026-12-03") === 3);
    ok("listarDias é inclusivo", igual(periodo.listarDias("2026-12-01", "2026-12-03"), ["2026-12-01", "2026-12-02", "2026-12-03"]));
    ok("listarDias vazio se de > ate", periodo.listarDias("2026-12-03", "2026-12-01").length === 0);
    ok("inicioSemana volta para a segunda", periodo.inicioSemana("2026-12-03") === "2026-11-30" && periodo.inicioSemana("2026-12-06") === "2026-11-30");
  }

  // referências: quinta comum
  {
    const r = periodo.referenciasDePeriodo(QUINTA);
    ok("hoje/ontem/anteontem", r.hoje === "2026-12-03" && r.ontem === "2026-12-02" && r.anteontem === "2026-12-01");
    ok("esta semana = segunda..hoje", igual(r.estaSemana, { de: "2026-11-30", ate: "2026-12-03" }));
    ok("semana passada = segunda..domingo", igual(r.semanaPassada, { de: "2026-11-23", ate: "2026-11-29" }));
    ok("este mês = 01..hoje", igual(r.esteMes, { de: "2026-12-01", ate: "2026-12-03" }));
    ok("mês passado = 01..último dia", igual(r.mesPassado, { de: "2026-11-01", ate: "2026-11-30" }));
    ok("últimos 7 dias incluem hoje", igual(r.ultimos7, { de: "2026-11-27", ate: "2026-12-03" }));
    ok("últimos 30 dias incluem hoje", igual(r.ultimos30, { de: "2026-11-04", ate: "2026-12-03" }));
  }

  // referências: virada de ano
  {
    const r = periodo.referenciasDePeriodo(VIRADA);
    ok("virada: esta semana cruza o ano", igual(r.estaSemana, { de: "2025-12-29", ate: "2026-01-01" }));
    ok("virada: semana passada cruza o ano", igual(r.semanaPassada, { de: "2025-12-22", ate: "2025-12-28" }));
    ok("virada: este mês começa no dia 1", igual(r.esteMes, { de: "2026-01-01", ate: "2026-01-01" }));
    ok("virada: mês passado = dezembro anterior", igual(r.mesPassado, { de: "2025-12-01", ate: "2025-12-31" }));
  }

  // referências: fevereiro de 28 dias antes (domingo) e bissexto
  {
    const r = periodo.referenciasDePeriodo(MARCO);
    ok("domingo: semana começa na segunda anterior", igual(r.estaSemana, { de: "2026-02-23", ate: "2026-03-01" }));
    ok("fevereiro de 28 dias no mês passado", igual(r.mesPassado, { de: "2026-02-01", ate: "2026-02-28" }));
    const b = periodo.referenciasDePeriodo(BISSEXTO);
    ok("bissexto: mês passado termina em 29/02", igual(b.mesPassado, { de: "2028-02-01", ate: "2028-02-29" }));
  }

  // últimos N
  {
    ok("ultimosNDias 7", igual(periodo.ultimosNDias(7, QUINTA), { de: "2026-11-27", ate: QUINTA }));
    ok("ultimasNSemanas 2 = 14 dias até hoje", igual(periodo.ultimasNSemanas(2, QUINTA), { de: "2026-11-20", ate: QUINTA }));
  }

  // diaDoMes
  {
    ok("diaDoMes: dia já passou → mês corrente", periodo.diaDoMes(2, QUINTA) === "2026-12-02");
    ok("diaDoMes: dia de hoje → hoje", periodo.diaDoMes(3, QUINTA) === QUINTA);
    ok("diaDoMes: dia ainda não chegou → mês anterior", periodo.diaDoMes(15, QUINTA) === "2026-11-15");
    ok("diaDoMes: 31 em mês de 30 dias → null", periodo.diaDoMes(31, QUINTA) === null);
    ok("diaDoMes: 31 no mês corrente com 31 dias", periodo.diaDoMes(31, "2026-12-31") === "2026-12-31");
    ok("diaDoMes: 29 em fevereiro bissexto", periodo.diaDoMes(29, BISSEXTO) === "2028-02-29");
  }

  // mesInteiro
  {
    ok("mesInteiro passado", igual(periodo.mesInteiro(10, QUINTA), { de: "2026-10-01", ate: "2026-10-31" }));
    ok("mesInteiro corrente vai até hoje", igual(periodo.mesInteiro(12, QUINTA), { de: "2026-12-01", ate: "2026-12-03" }));
    ok("mesInteiro futuro → ano anterior", igual(periodo.mesInteiro(2, QUINTA), { de: "2026-02-01", ate: "2026-02-28" }));
    ok("mesInteiro com ano explícito (bissexto)", igual(periodo.mesInteiro(2, QUINTA, 2028), { de: "2028-02-01", ate: "2028-02-29" }));
    ok("mesInteiro mês inválido → null", periodo.mesInteiro(13, QUINTA) === null);
  }

  // validação do período
  {
    ok("validar: período ok → null", periodo.validarPeriodoVendas("2026-11-01", "2026-12-03", QUINTA) === null);
    const deMaior = periodo.validarPeriodoVendas("2026-12-03", "2026-11-01", QUINTA);
    ok("validar: de > ate", deMaior && deMaior.erro === "PERIODO_INVALIDO" && /depois da data final/.test(deMaior.mensagem));
    const futuro = periodo.validarPeriodoVendas("2026-12-01", "2026-12-04", QUINTA);
    ok("validar: ate > hoje com mensagem", futuro && futuro.erro === "PERIODO_INVALIDO" && futuro.mensagem === "A data final não pode ser depois de hoje (03/12/2026).");
    ok("validar: 366 dias ok", periodo.validarPeriodoVendas("2025-12-03", "2026-12-03", QUINTA) === null);
    const grande = periodo.validarPeriodoVendas("2025-12-02", "2026-12-03", QUINTA);
    ok("validar: 367 dias erro", grande && grande.erro === "PERIODO_INVALIDO" && grande.mensagem === "O período máximo é de 366 dias (pedido: 367).");
    const invalida = periodo.validarPeriodoVendas("2026-02-30", "2026-03-01", QUINTA);
    ok("validar: 2026-02-30 inválida", invalida && invalida.erro === "PERIODO_INVALIDO");
    const anoAntigo = periodo.validarPeriodoVendas("1999-12-31", "2000-01-02", QUINTA);
    ok("validar: ano < 2000 rejeitado", anoAntigo && anoAntigo.erro === "PERIODO_INVALIDO" && /2000 e 2100/.test(anoAntigo.mensagem));
    const anoFuturo = periodo.validarPeriodoVendas("2026-12-01", "2101-01-01", "2101-01-02");
    ok("validar: ano > 2100 rejeitado", anoFuturo && anoFuturo.erro === "PERIODO_INVALIDO");
    ok("validar: limites 2000 e 2100 aceitos", periodo.validarPeriodoVendas("2000-01-01", "2000-01-02", QUINTA) === null && periodo.validarPeriodoVendas("2100-12-30", "2100-12-31", "2100-12-31") === null);
  }

  // granularidade
  {
    ok("granularidadePara 62 → dia", periodo.granularidadePara(62) === "dia");
    ok("granularidadePara 63 → semana", periodo.granularidadePara(63) === "semana");
    ok("granularidadePara 182 → semana", periodo.granularidadePara(182) === "semana");
    ok("granularidadePara 183 → mes", periodo.granularidadePara(183) === "mes");
  }

  // agruparSerie
  {
    const pontos = [
      { dia: "2026-11-30", fonte: "central", vendas: 10, faturamento: 100.114, lucro: null },
      { dia: "2026-12-01", fonte: "central", vendas: 5, faturamento: null, lucro: null },
      { dia: "2026-12-02", fonte: "ao_vivo", vendas: 3, faturamento: 50.006, lucro: null },
      { dia: "2026-12-03", fonte: "central", vendas: null, faturamento: null, lucro: null },
      { dia: "2026-12-04", fonte: "sem_dado", vendas: null, faturamento: null, lucro: null },
    ];
    const sem = periodo.agruparSerie(pontos, "semana");
    ok("agruparSerie: semana gera um grupo", sem.length === 1);
    const g = sem[0];
    ok("agruparSerie: de/ate = primeiro/último dia presente", g.de === "2026-11-30" && g.ate === "2026-12-04");
    ok("agruparSerie: fontes diferentes → misto", g.fonte === "misto");
    ok("agruparSerie: soma só os não-null (round 2)", g.vendas === 18 && g.faturamento === 150.12);
    ok("agruparSerie: lucro todo null → null", g.lucro === null);

    const todosNull = periodo.agruparSerie([{ dia: "2026-12-02", fonte: "sem_dado", vendas: null, faturamento: null, lucro: null }], "mes");
    ok("agruparSerie: tudo null continua null", todosNull[0].vendas === null && todosNull[0].faturamento === null && todosNull[0].lucro === null && todosNull[0].fonte === "sem_dado");

    const porDia = periodo.agruparSerie(pontos, "dia");
    ok("agruparSerie: dia devolve igual", porDia.length === pontos.length && porDia[0] === pontos[0]);

    const porMes = periodo.agruparSerie([
      { dia: "2026-11-30", fonte: "central", vendas: 1, faturamento: 10, lucro: 2 },
      { dia: "2026-12-01", fonte: "central", vendas: 2, faturamento: 20, lucro: 3 },
    ], "mes");
    ok("agruparSerie: mês agrupa por AAAA-MM", porMes.length === 2 && porMes[0].de === "2026-11-30" && porMes[1].de === "2026-12-01");

    const duasColunas = periodo.agruparSerie([
      { dia: "2026-12-02", fonte: "central", vendas: 1, faturamento: 100, lucro: 20, lucroProvisorio: null },
      { dia: "2026-12-03", fonte: "central_live", vendas: 1, faturamento: 150, lucro: null, lucroProvisorio: 30, provisorio: true },
    ], "semana");
    ok("agruparSerie: lucro oficial separado do provisório", duasColunas[0].lucro === 20 && duasColunas[0].lucroProvisorio === 30);
    ok("agruparSerie: bucket sinaliza LIVE sem padding falso", duasColunas[0].provisorio === true && !duasColunas[0].provisorioIncompleto);

    const provisorioIncompleto = periodo.agruparSerie([
      { dia: "2026-12-02", fonte: "central_live", vendas: 1, faturamento: 100, lucro: null, lucroProvisorio: 20, provisorio: true },
      { dia: "2026-12-03", fonte: "central_live", vendas: 1, faturamento: 150, lucro: null, lucroProvisorio: null, provisorio: true, provisorioIncompleto: true },
    ], "semana");
    ok("agruparSerie: incompleto zera o provisório do bucket", provisorioIncompleto[0].lucroProvisorio === null
      && provisorioIncompleto[0].provisorioIncompleto === true && provisorioIncompleto[0].lucro === null);
  }

  // texto e prompt
  {
    const texto = periodo.textoReferencias(QUINTA);
    ok("textoReferencias contém ontem", texto.includes("ontem: 2026-12-02"));
    ok("textoReferencias: uma linha por referência", texto.split("\n").length === 9 && texto.split("\n").every((l) => l.startsWith("- ")));
    const prompt = montarPromptSistema({ hoje: QUINTA });
    ok("prompt: data de hoje", prompt.includes("Hoje é 2026-12-03 (horário de São Paulo)."));
    ok("prompt: rótulos literais de margem", prompt.includes("margem efetiva (vendas realizadas, Central)")
      && prompt.includes("margem projetada (anúncio, mesmo cálculo da tela de Anúncios)"));
    ok("prompt: roteia efetiva pelas vendas e projetada pelo margem_prejuizo", prompt.includes("vendas_resumo")
      && prompt.includes("vendas_top_produtos") && prompt.includes("margem_prejuizo") && prompt.includes("provisória"));
    ok("prompt: trata margem ambígua", prompt.includes("Como está minha margem?") && prompt.includes("pergunte em uma linha"));
    ok("prompt: margem_prejuizo usa busca e status todos", prompt.includes("margem_prejuizo")
      && prompt.includes("`busca`") && prompt.includes('`status: "todos"`') && prompt.includes("paginado"));
    ok("prompt: margem realizada vem da própria margem_prejuizo", prompt.includes("realizada/efetiva do anúncio vem na própria margem_prejuizo")
      && prompt.includes("NÃO chame vendas_*"));
    ok("prompt: não usa mais a regra antiga de itens LOSS/LOW_MARGIN", !prompt.includes("nos itens devolvidos (LOSS/LOW_MARGIN)"));
    ok("prompt: limitações projetadaAusente/BUSCA_MLB_LIMITADA", prompt.includes("BUSCA_MLB_LIMITADA") && prompt.includes("projetadaAusente"));
    ok("prompt: tabela de referências", prompt.includes("ontem: 2026-12-02") && prompt.includes("semana passada: 2026-11-23 a 2026-11-29"));
    ok("prompt: regras de período", prompt.includes("no máximo 366 dias") && prompt.includes("Hoje e ontem são o dia inteiro daquela data (de = ate)."));
    ok("prompt: não agrupa dia e mês por extenso na mesma regra", !prompt.includes("- datas por extenso (\"1º de novembro\", \"novembro de 2026\")"));
    ok("prompt: dia por extenso = um dia só (de = ate)", prompt.includes("data por extenso com dia (\"1º de novembro\", \"15 de outubro de 2026\") = aquele DIA só (de = ate;") && prompt.includes("o mais recente que não está no futuro"));
    ok("prompt: mês por extenso com ano = mês inteiro", prompt.includes("mês por extenso com ano (\"novembro de 2026\") = o mês inteiro"));
    ok("prompt: mantém o resto igual", prompt.includes("Use SOMENTE números que vieram das ferramentas") && prompt.includes("Contexto da tela:"));
  }

  console.log(`\nchatIaPeriodo: ${checks} checks ok`);
}

try {
  run();
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
