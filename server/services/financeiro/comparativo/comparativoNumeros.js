// server/services/financeiro/comparativo/comparativoNumeros.js
//
// Conferidor PURO dos números da saída da IA contra o comparativo.
// Conjuntos SEPARADOS: dinheiro (valores moeda, absoluta moeda, lcDe/lcAte/delta),
// percentual ("%" : valores percentuais + percentual das variações) e pontos
// ("p.p." / "pontos percentuais" / "pontos": absoluta de indicador percentual).
// Sem unidade casa com qualquer conjunto. Compara em módulo com tolerância de
// meia unidade da última casa escrita; com sinal explícito (- ou +) só passa se
// existir valor conhecido NEGATIVO (ou POSITIVO) correspondente.
//
// Reconhece R$ 1.234,56, -R$ 10, R$ 120 mil/k, R$ 1,2 milhão/mi, R$ 3 bi,
// 12,3%, 12 %, 3 p.p., 3 pontos percentuais, 20 por cento, 25 reais, 3 bilhões.
// Normaliza NFKC antes de varrer (largura total); dígito Unicode não ASCII que
// sobrar reprova. Liberados: anos 2000-2100, datas/competências, inteiro até 31
// sem unidade SÓ em contagem estrutural (mês/meses, dia(s), semana(s), produto(s),
// anúncio(s), item/itens, ação/ações, indicador(es), ponto(s) de atenção, ou
// "dia 5"/"5 de outubro") e sequência de produto (igualdade) sem unidade.
// Reprovam: número colado em letra desconhecida, 3x/3 vezes, R$ sem número,
// número por extenso com unidade, frações (metade/terço/quarto/quinto fração),
// "dobrou/triplicou/quadruplicou/pela metade" e contagens não estruturais.

const TIPO_PADRAO = Object.freeze({
  receitaBruta: "moeda",
  receitaLiquida: "moeda",
  lc: "moeda",
  mc: "percentual",
  ads: "moeda",
  tacos: "percentual",
  tacox: "percentual",
  resultadoFinal: "moeda",
  cobertura: "percentual",
});

const PONTOS_DE_ATENCAO = "pontos?(?!\\s+de\\s+aten[çc][ãa]o)";
const SUFIXO = [
  "\\s*(?:%|p\\.\\s?p\\.?)(?![A-Za-zÀ-ÿ0-9])",
  "\\s+(?:por\\s+cento|porcento|pontos?\\s+percentuais?|" + PONTOS_DE_ATENCAO
    + "|reais|real|vezes|x|milh(?:ões|oes|ão|ao)|bilh(?:ões|oes|ão|ao)|mil|mi|bi|k)(?![A-Za-zÀ-ÿ0-9])(?:\\s+(?:de\\s+)?(?:reais|real))?",
  "(?:milh(?:ões|oes|ão|ao)|bilh(?:ões|oes|ão|ao)|mil|mi|bi|k)(?![A-Za-zÀ-ÿ0-9])(?:\\s+(?:de\\s+)?(?:reais|real))?",
  "[A-Za-zÀ-ÿ]+",
].join("|");

// Grupos: data | num (sinalA, moeda, sinalB, mant, dec, tail).
const TOKEN_RE = new RegExp(
  "(?<data>\\d{4}-\\d{2}(?:-\\d{2})?|\\d{1,2}\\/\\d{4}|\\d{1,2}\\/\\d{1,2}\\/\\d{2,4})"
  + "|(?<num>(?:(?<sinalA>[-+\\u2212])\\s*)?(?:(?<moeda>R\\$)\\s*)?(?:(?<sinalB>[-+\\u2212])\\s*)?"
  + "(?<mant>\\d{1,3}(?:\\.\\d{3})+|\\d+)(?:[.,](?<dec>\\d+))?(?<tail>" + SUFIXO + ")?)",
  "gi"
);

const PALAVRA_NUMERO = "(?:zero|um|uma|dois|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezasseis|dezessete|dezassete|dezoito|dezenove|dezanove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzentos|duzentas|trezentos|trezentas|quatrocentos|quatrocentas|quinhentos|quinhentas|seiscentos|seiscentas|setecentos|setecentas|oitocentos|oitocentas|novecentos|novecentas|meio|meia|mil|milh[ãa]o|milh[õo]es|bilh[ãa]o|bilh[õo]es)";
const UNIDADE_PALAVRA = "(?:por\\s+cento|porcento|pontos?\\s+percentuais?|" + PONTOS_DE_ATENCAO
  + "|de\\s+reais|de\\s+real|reais|real|milh[õo]es|milh[ãa]o|bilh[õo]es|bilh[ãa]o|mil|mi|bi|vezes|x|k|%)";
const RE_EXTENSO_UNIDADE = new RegExp(
  "(?<![A-Za-zÀ-ÿ0-9])" + PALAVRA_NUMERO + "(?:\\s+(?:e\\s+)?" + PALAVRA_NUMERO
  + ")*\\s*" + UNIDADE_PALAVRA + "(?![A-Za-zÀ-ÿ0-9])",
  "gi"
);
const RE_FORMA_PROIBIDA = /(?<![A-Za-zÀ-ÿ0-9])(?:pela\s+metade|(?:dobrou|dobraram|duplicou|duplicaram|triplicou|triplicaram|quadruplicou|quadruplicaram|quintuplicou|quintuplicaram|multiplicou|multiplicaram))(?![A-Za-zÀ-ÿ0-9])/gi;
const NUM_WORD_FRACAO = "(?:um|uma|dois|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezassete|dezessete|dezoito|dezenove|dezanove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzentos|duzentas|trezentos|trezentas|quatrocentos|quatrocentas|quinhentos|quinhentas|seiscentos|seiscentas|setecentos|setecentas|oitocentos|oitocentas|novecentos|novecentas)";
const RE_FRACAO = new RegExp(
  "(?<![A-Za-zÀ-ÿ0-9])(?:metade|ter[çc]os?|" + NUM_WORD_FRACAO
  + "\\s+(?:quartos?|quintos?)|(?:quartos?|quintos?)\\s+(?:de|do|da|dos|das))(?![A-Za-zÀ-ÿ0-9])",
  "gi"
);

const MESES = new Set([
  "janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho",
  "agosto", "setembro", "outubro", "novembro", "dezembro",
]);
const PALAVRAS_NAO_ADJETIVO = new Set([
  "de", "do", "da", "dos", "das", "em", "no", "na", "nos", "nas", "por", "pelo",
  "pela", "pelos", "pelas", "para", "pra", "pro", "com", "sem", "e", "ou", "a",
  "o", "as", "os", "um", "uma", "uns", "umas", "ao", "aos", "que", "se", "nao",
  "mais", "menos", "muito", "muita", "muitos", "muitas", "pouco", "pouca",
  "poucos", "poucas", "apenas", "so", "cada", "todo", "toda", "todos", "todas",
  "ja", "ainda", "sobre", "entre", "ate", "desde", "apos", "ante", "contra",
  "perante", "mediante", "conforme", "segundo", "eh", "sao", "foi", "foram",
  "ser", "sera", "serao", "ter", "tem", "tinha", "houve", "ha", "vai", "vao",
  "deve", "devem", "pode", "podem", "esta", "estao", "esse", "essa", "esses",
  "essas", "este", "estes", "estas", "isso", "isto", "aquilo", "ele", "ela",
  "eles", "elas",
]);
const NOUN_ESTRUTURAL = "(?:m[êe]s|meses|dias?|semanas?|produtos?|an[úu]ncios?|(?:item|itens)|a[çc][ãa]o|a[çc][õo]es|indicador(?:es)?|pontos?\\s+de\\s+aten[çc][ãa]o)";

function numeroFinito(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function tiposDoComparativo(comparativo) {
  const tipos = { ...TIPO_PADRAO };
  const lista = comparativo && Array.isArray(comparativo.indicadores) ? comparativo.indicadores : [];
  for (const ind of lista) {
    if (!ind || typeof ind.id !== "string") continue;
    if (ind.tipo === "moeda" || ind.tipo === "percentual") tipos[ind.id] = ind.tipo;
  }
  return tipos;
}

function sequenciasDeTexto(s) {
  const normal = String(s).replace(/(?<=\d)[.,](?=\d)/g, "");
  return normal.match(/\d+/g) || [];
}

function montarProdutos(comparativo) {
  const literais = [];
  const sequencias = new Set();
  const produtos = comparativo && comparativo.produtos && typeof comparativo.produtos === "object"
    ? comparativo.produtos : null;
  if (!produtos) return { literais, sequencias };
  for (const campo of ["subiram", "cairam"]) {
    const itens = Array.isArray(produtos[campo]) ? produtos[campo] : [];
    for (const item of itens) {
      if (!item || typeof item !== "object") continue;
      for (const chave of ["chave", "titulo"]) {
        const texto = item[chave];
        if (typeof texto !== "string" || !texto.trim()) continue;
        literais.push(texto.trim());
        for (const run of sequenciasDeTexto(texto)) sequencias.add(run);
      }
    }
  }
  return { literais, sequencias };
}

function montarConhecidos(comparativo) {
  const tipos = tiposDoComparativo(comparativo);
  const dinheiro = [];
  const percentual = [];
  const pontos = [];
  const c = comparativo && typeof comparativo === "object" ? comparativo : {};

  const lerValores = (valores) => {
    if (!valores || typeof valores !== "object") return;
    for (const [id, v] of Object.entries(valores)) {
      if (!numeroFinito(v)) continue;
      if (tipos[id] === "percentual") percentual.push(v);
      else dinheiro.push(v);
    }
  };
  const lerVariacoes = (variacoes) => {
    if (!variacoes || typeof variacoes !== "object") return;
    for (const [id, vari] of Object.entries(variacoes)) {
      if (!vari || typeof vari !== "object") continue;
      if (numeroFinito(vari.absoluta)) {
        if (tipos[id] === "percentual") pontos.push(vari.absoluta);
        else dinheiro.push(vari.absoluta);
      }
      if (numeroFinito(vari.percentual)) percentual.push(vari.percentual);
    }
  };

  for (const mes of Array.isArray(c.meses) ? c.meses : []) {
    if (!mes || typeof mes !== "object") continue;
    lerValores(mes.valores);
    lerVariacoes(mes.variacoes);
  }
  if (c.periodoCompleto && typeof c.periodoCompleto === "object") lerVariacoes(c.periodoCompleto.variacoes);
  const produtos = c.produtos && typeof c.produtos === "object" ? c.produtos : null;
  if (produtos) {
    for (const campo of ["subiram", "cairam"]) {
      const itens = Array.isArray(produtos[campo]) ? produtos[campo] : [];
      for (const item of itens) {
        if (!item || typeof item !== "object") continue;
        for (const chave of ["lcDe", "lcAte", "delta"]) {
          if (numeroFinito(item[chave])) dinheiro.push(item[chave]);
        }
      }
    }
  }
  return { dinheiro, percentual, pontos, ...montarProdutos(c) };
}

function normalizarPalavra(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function multiplicadorDe(nome) {
  if (nome === "k" || nome === "mil") return 1000;
  if (nome === "mi" || nome === "milhao" || nome === "milhoes") return 1000000;
  if (nome === "bi" || nome === "bilhao" || nome === "bilhoes") return 1000000000;
  return null;
}

// { tipo: "nenhuma" | "dinheiro" | "percentual" | "pontos" | "multiplicador" | "invalido", mult }
function classificarSufixo(bruto) {
  if (!bruto) return { tipo: "nenhuma", mult: 1 };
  const t = normalizarPalavra(bruto);
  if (t === "%") return { tipo: "percentual", mult: 1 };
  const semEspacos = t.replace(/\s+/g, "");
  if (/^p\.?p\.?$/.test(semEspacos)) return { tipo: "pontos", mult: 1 };
  if (t === "x" || t === "vezes") return { tipo: "invalido", mult: 1 };
  if (t === "por cento" || t === "porcento") return { tipo: "percentual", mult: 1 };
  if (/^pontos?(?: percentuais?)?$/.test(t)) return { tipo: "pontos", mult: 1 };

  let nucleo = t;
  let ehDinheiro = false;
  const comMoeda = /^(.*?)(?:\s+(?:de\s+)?(reais|real))$/.exec(nucleo);
  if (comMoeda) {
    nucleo = String(comMoeda[1] || "").trim();
    ehDinheiro = true;
  } else if (nucleo === "reais" || nucleo === "real") {
    nucleo = "";
    ehDinheiro = true;
  }
  if (!nucleo) return ehDinheiro ? { tipo: "dinheiro", mult: 1 } : { tipo: "nenhuma", mult: 1 };
  const mult = multiplicadorDe(nucleo);
  if (mult === null) return { tipo: "invalido", mult: 1 };
  return ehDinheiro ? { tipo: "dinheiro", mult } : { tipo: "multiplicador", mult };
}

function ehLetraOuDigito(ch) {
  return ch !== "" && ch !== undefined && /[A-Za-zÀ-ÿ0-9]/.test(ch);
}

function podeMascarar(t, ini, fim) {
  const antes = ini > 0 ? t[ini - 1] : "";
  const depois = fim < t.length ? t[fim] : "";
  if (ehLetraOuDigito(antes) || ehLetraOuDigito(depois)) return false;
  if ((antes === "." || antes === ",") && /[0-9]/.test(t[ini - 2] || "")) return false;
  if ((depois === "." || depois === ",") && /[0-9]/.test(t[fim + 1] || "")) return false;
  const prefixo = t.slice(0, ini)
    .replace(/[\s\u00a0]+$/, "")
    .replace(/[-+\u2212]\s*$/, "")
    .replace(/[\s\u00a0]+$/, "");
  if (/R\$$/i.test(prefixo)) return false;
  const sufixo = t.slice(fim).replace(/^[\s\u00a0]+/, "");
  const reSufixo = new RegExp(
    "^(?:%|p\\.\\s?p\\.?(?![A-Za-zÀ-ÿ0-9])|(?:milh(?:ões|oes|ão|ao)|bilh(?:ões|oes|ão|ao)|mil|mi|bi|k)(?![A-Za-zÀ-ÿ0-9])"
    + "|reais(?![A-Za-zÀ-ÿ0-9])|real(?![A-Za-zÀ-ÿ0-9])|vezes(?![A-Za-zÀ-ÿ0-9])|x(?![A-Za-zÀ-ÿ0-9])"
    + "|por\\s+cento(?![A-Za-zÀ-ÿ0-9])|" + PONTOS_DE_ATENCAO + "(?![A-Za-zÀ-ÿ0-9]))",
    "i"
  );
  return !reSufixo.test(sufixo);
}

function mascararProdutos(texto, literais) {
  let t = texto;
  const ordenados = [...literais].sort((a, b) => b.length - a.length);
  for (const literal of ordenados) {
    const alvo = literal.toLowerCase();
    let from = 0;
    let out = "";
    const low = t.toLowerCase();
    while (from <= t.length) {
      const idx = low.indexOf(alvo, from);
      if (idx === -1) {
        out += t.slice(from);
        break;
      }
      const fim = idx + literal.length;
      out += t.slice(from, idx);
      out += podeMascarar(t, idx, fim) ? " ".repeat(literal.length) : t.slice(idx, fim);
      from = fim;
    }
    t = out;
  }
  return t;
}

function bate(alvos, valorAbs, tolerancia, sinal) {
  for (const alvo of alvos) {
    if (sinal === "-" && !(alvo < 0)) continue;
    if (sinal === "+" && !(alvo > 0)) continue;
    const alvoAbs = Math.abs(alvo);
    if (Math.abs(alvoAbs - valorAbs) <= tolerancia + 1e-9) return true;
  }
  return false;
}

function ehSequenciaDeProduto(digitos, sequencias) {
  if (!digitos || !sequencias || !sequencias.size) return false;
  for (const seq of sequencias) {
    if (seq === digitos) return true;
  }
  return false;
}

function ehContagemEstrutural(texto, inicio, fim) {
  const antes = texto.slice(0, inicio).trimEnd();
  const mAntes = /([A-Za-zÀ-ÿ]+)$/.exec(antes);
  if (mAntes && normalizarPalavra(mAntes[1]) === "dia") return true;
  const depois = texto.slice(fim);
  const mDe = /^\s+de\s+([A-Za-zÀ-ÿ]+)/i.exec(depois);
  if (mDe && MESES.has(normalizarPalavra(mDe[1]))) return true;
  const reDireto = new RegExp("^\\s*" + NOUN_ESTRUTURAL + "(?![A-Za-zÀ-ÿ0-9])", "i");
  if (reDireto.test(depois)) return true;
  const mAdj = /^\s+([A-Za-zÀ-ÿ]+)\s+(.*)$/.exec(depois);
  if (mAdj) {
    const palavra = normalizarPalavra(mAdj[1]);
    if (!PALAVRAS_NAO_ADJETIVO.has(palavra)
      && new RegExp("^" + NOUN_ESTRUTURAL + "(?![A-Za-zÀ-ÿ0-9])", "i").test(mAdj[2])) return true;
  }
  return false;
}

function proibicoesDePalavras(texto) {
  const achados = [];
  for (const re of [RE_EXTENSO_UNIDADE, RE_FORMA_PROIBIDA, RE_FRACAO]) {
    re.lastIndex = 0;
    let m = re.exec(texto);
    while (m !== null) {
      achados.push(String(m[0]).trim());
      m = re.exec(texto);
    }
  }
  return achados;
}

function rsSemNumero(texto) {
  const achados = [];
  const re = /R\$/gi;
  let m = re.exec(texto);
  while (m !== null) {
    const resto = texto.slice(m.index + m[0].length);
    if (!/^\s*(?:[-+\u2212]\s*)?(?:\d{1,3}(?:\.\d{3})+|\d+)/.test(resto)) achados.push("R$");
    m = re.exec(texto);
  }
  return achados;
}

function digitosUnicodeNaoAscii(texto) {
  const achados = [];
  for (const ch of texto) {
    if (/[0-9]/.test(ch)) continue;
    if (/\p{Nd}/u.test(ch)) achados.push(ch);
  }
  return achados;
}

function conferirNumeros(texto, comparativo) {
  if (typeof texto !== "string" || !texto) return { ok: true, desconhecidos: [] };
  const entrada = texto.normalize("NFKC");
  const conhecidos = montarConhecidos(comparativo);
  const varrido = mascararProdutos(entrada, conhecidos.literais);
  const desconhecidos = [
    ...digitosUnicodeNaoAscii(varrido),
    ...proibicoesDePalavras(varrido),
    ...rsSemNumero(varrido),
  ];

  TOKEN_RE.lastIndex = 0;
  let m = TOKEN_RE.exec(varrido);
  while (m !== null) {
    const g = m.groups || {};
    if (g.num) {
      const bruto = String(g.num).trim();
      const mantissa = String(g.mant || "");
      const decimais = g.dec ? String(g.dec) : "";
      const sufixo = classificarSufixo(g.tail);
      const temMoeda = Boolean(g.moeda);
      const sinalBruto = g.sinalA || g.sinalB || null;
      const sinal = sinalBruto === "+" ? "+" : (sinalBruto ? "-" : null);
      const casas = decimais ? decimais.length : 0;
      const valorMantissa = Number(decimais ? `${mantissa.replace(/\./g, "")}.${decimais}` : mantissa.replace(/\./g, ""));
      if (!Number.isFinite(valorMantissa)) {
        desconhecidos.push(bruto);
      } else {
        let tipo;
        let mult = 1;
        let temUnidade = true;
        if (sufixo.tipo === "invalido") tipo = "invalido";
        else if (temMoeda) { tipo = "dinheiro"; mult = sufixo.mult || 1; }
        else if (sufixo.tipo === "dinheiro") { tipo = "dinheiro"; mult = sufixo.mult || 1; }
        else if (sufixo.tipo === "percentual") { tipo = "percentual"; mult = 1; }
        else if (sufixo.tipo === "pontos") { tipo = "pontos"; mult = 1; }
        else if (sufixo.tipo === "multiplicador") { tipo = "numero"; mult = sufixo.mult || 1; }
        else { tipo = "numero"; mult = 1; temUnidade = false; }

        const valor = Math.abs(valorMantissa * mult);
        const tolerancia = 0.5 * mult * (10 ** -casas);
        const digitos = `${mantissa.replace(/\D/g, "")}${decimais}`;
        let conhecido = false;
        if (tipo === "invalido") {
          conhecido = false;
        } else if (tipo === "numero") {
          const ehInteiro = casas === 0 && Number.isInteger(valor);
          const inicio = m.index;
          const fim = m.index + m[0].length;
          if (!temUnidade && ehInteiro && valor >= 2000 && valor <= 2100) conhecido = true;
          else if (!temUnidade && ehInteiro && valor <= 31) {
            conhecido = ehContagemEstrutural(varrido, inicio, fim)
              || ehSequenciaDeProduto(digitos, conhecidos.sequencias);
          } else if (!temUnidade && ehSequenciaDeProduto(digitos, conhecidos.sequencias)) conhecido = true;
          else {
            conhecido = bate(conhecidos.dinheiro, valor, tolerancia, sinal)
              || bate(conhecidos.percentual, valor, tolerancia, sinal)
              || bate(conhecidos.pontos, valor, tolerancia, sinal);
          }
        } else if (tipo === "dinheiro") {
          conhecido = bate(conhecidos.dinheiro, valor, tolerancia, sinal);
        } else if (tipo === "percentual") {
          conhecido = bate(conhecidos.percentual, valor, tolerancia, sinal);
        } else {
          conhecido = bate(conhecidos.pontos, valor, tolerancia, sinal);
        }
        if (!conhecido) desconhecidos.push(bruto);
      }
    }
    m = TOKEN_RE.exec(varrido);
  }

  return { ok: desconhecidos.length === 0, desconhecidos };
}

module.exports = { conferirNumeros };
