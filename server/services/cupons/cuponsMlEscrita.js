// Cupons ML — adaptador de ESCRITA (Onda 3).
// Interface: agentes/_CONTRATO-ONDA23.md §E. Regras P4: agentes/F0-A/RELATORIO.md.
// Toda escrita obtém token válido antes e chama mlFetch com noRefresh:true +
// timeoutMs, sem retry automático. Erros nunca carregam corpo cru nem token.
const { erroCupons, ehCupomExclusivo } = require("./cuponsModelo");

const TIPO_CUPOM_ML = "SELLER_COUPON_CAMPAIGN";

const CAMPOS_CRIAR = Object.freeze([
  "nome",
  "codigo",
  "tipo",
  "valor",
  "desconto_maximo",
  "valor_minimo",
  "orcamento",
  "inicio",
  "fim",
]);

const CAMPOS_EDITAVEIS = Object.freeze({
  agendado: Object.freeze(["nome", "inicio", "fim", "orcamento", "valor", "desconto_maximo", "valor_minimo"]),
  ativo: Object.freeze(["nome", "fim", "orcamento"]),
});

const ACOES = Object.freeze(["criar", "editar", "encerrar", "excluir"]);
const REGEX_CODIGO_PARCIAL = /^[A-Z0-9]{1,10}$/;
const REGEX_ID_SEGURO = /^[A-Za-z0-9_-]{1,64}$/;
const LIMITE_CANDIDATOS = 500;
const CONCORRENCIA_CANDIDATOS = 2;
const LIMITE_PAGINA_ITENS = 50;
const MAX_PAGINAS_ITENS = 20;
const TIMEOUT_PADRAO_MS = 20000;
const AVISO_RELEITURA = "não foi possível reler o cupom";

const REGRAS_DICA_P4 = [
  (t) => (t.includes("start_date cannot be earlier than today") ? "A data de início não pode ser anterior a hoje." : null),
  (t) => (t.includes("finish_date cannot be earlier than start_date") ? "A data de término não pode ser anterior à data de início." : null),
  (t) => (t.includes("maximum period cannot exceed the allowed") ? "O período máximo é de 31 dias." : null),
  (t) => (t.includes("minimum period cannot be lower than allowed") ? "O período mínimo é de 1 dia." : null),
  (t) => (/the field .+ not upgradable/.test(t) ? "Este campo não pode ser alterado com a campanha ativa." : null),
  (t) => (t.includes("the promotion budget cannot be decreased") ? "O orçamento só pode ser aumentado." : null),
  (t) => (t.includes("the name already exists") ? "Já existe um cupom com este nome." : null),
  (t) => (t.includes("the fixed_percentage is greater than allowed") ? "A porcentagem máxima é 80%." : null),
  (t) => (t.includes("the fixed_percentage is less than allowed") ? "A porcentagem mínima é 5%." : null),
  (t) => {
    const m = /max_purchase_amount should be greater than min value allowed(?:\s+([0-9]+(?:[.,][0-9]+)?))?/.exec(t);
    if (!m) return null;
    return m[1]
      ? `O teto de reembolso deve ser maior que o mínimo permitido (${m[1]}).`
      : "O teto de reembolso deve ser maior que o mínimo permitido.";
  },
  (t) => (t.includes("fixed_percentage applied to min purchase amount should be lower than max purchase amount")
    ? "O desconto em % sobre a compra mínima deve ser menor que o teto de reembolso."
    : null),
  (t) => (t.includes("should be greater than max purchase amount value when campaign subtype is fixed percentage")
    ? "O orçamento deve ser maior que o teto de reembolso em campanhas de porcentagem."
    : null),
  (t) => {
    const m = /fixed_amount should be greater than min value allowed(?:\s+([0-9]+(?:[.,][0-9]+)?))?/.exec(t);
    if (!m) return null;
    return m[1]
      ? `O desconto fixo deve ser maior que o mínimo permitido (${m[1]}; 0 em todos os sites).`
      : "O desconto fixo deve ser maior que o mínimo permitido (0 em todos os sites).";
  },
  (t) => (t.includes("fixed_amount should be lower than min purchase amount")
    ? "O desconto fixo deve ser menor que a compra mínima."
    : null),
  (t) => {
    const m = /min_pu(?:r)?chase_amount\b.*?should be bigger than the min value:\s*([0-9]+(?:[.,][0-9]+)?)/.exec(t);
    if (!m) return null;
    return `A compra mínima está abaixo do mínimo permitido para este desconto (mínimo: ${m[1]}).`;
  },
  (t) => {
    const m = /min_pu(?:r)?chase_amount\b.*?should be lower than the max value:\s*([0-9]+(?:[.,][0-9]+)?)/.exec(t);
    if (!m) return null;
    return `A compra mínima está acima do máximo permitido para este desconto (máximo: ${m[1]}).`;
  },
  (t) => (t.includes("should be greater than benefit value when campaign subtype is fixed amount")
    ? "O orçamento deve ser maior que o valor do desconto fixo."
    : null),
];

function ehObjeto(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function temChave(obj, chave) {
  return Object.prototype.hasOwnProperty.call(obj, chave);
}

function erroEntrada(campo) {
  return erroCupons("ENTRADA_INVALIDA", campo ? { campo } : undefined);
}

function numeroEstrito(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function numeroFinito(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function p2(n) {
  return String(n).padStart(2, "0");
}

function p4(n) {
  return String(n).padStart(4, "0");
}

function parseData(v) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  const soData = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (soData) {
    const ano = Number(soData[1]);
    const mes = Number(soData[2]);
    const dia = Number(soData[3]);
    const d = new Date(ano, mes - 1, dia, 0, 0, 0, 0);
    if (d.getFullYear() !== ano || d.getMonth() !== mes - 1 || d.getDate() !== dia) return null;
    return d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function diaLocalMl(v) {
  const d = typeof v === "object" && v instanceof Date ? v : parseData(v);
  if (!d) return null;
  return `${p4(d.getFullYear())}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T00:00:00`;
}

function formatarAgoraMl(ms) {
  const d = new Date(ms);
  return `${p4(d.getFullYear())}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

function mensagensDoErroMl(data) {
  const out = [];
  const push = (v) => {
    if (typeof v === "string" && v.trim()) out.push(v.trim());
  };
  if (typeof data === "string") {
    push(data);
    return out;
  }
  if (!data || typeof data !== "object") return out;
  for (const campo of ["cause", "causes"]) {
    const lista = data[campo];
    if (!Array.isArray(lista)) continue;
    for (const item of lista) {
      if (typeof item === "string") push(item);
      else if (ehObjeto(item)) {
        push(item.message);
        push(item.description);
      }
    }
  }
  push(data.message);
  if (typeof data.error === "string") push(data.error);
  push(data.detail);
  return out;
}

function dicaRecusaMl(data) {
  const mensagens = mensagensDoErroMl(data);
  if (!mensagens.length) return null;
  const texto = mensagens.join(" | ").toLowerCase().replace(/\s+/g, " ");
  for (const regra of REGRAS_DICA_P4) {
    const dica = regra(texto);
    if (dica) return dica;
  }
  return null;
}

// ADENDO 5 §B: recusa do ML em PUT/DELETE de cupom exclusivo. Só traduzimos
// quando o motivo indicar não permitido/capability/forbidden; nunca presumimos
// a recusa antes de chamar a API.
const REGEX_MOTIVO_EXCLUSIVO = /(not[\s_-]*allowed|not[\s_-]*permitted|not[\s_-]*authorized|capabilit|forbidden|n[ãa]o[\s_-]+permitid)/i;

function motivoRecusaExclusivoMl(data) {
  const partes = mensagensDoErroMl(data);
  if (ehObjeto(data)) {
    for (const campo of ["code", "reason", "error_code"]) {
      if (typeof data[campo] === "string" && data[campo].trim()) partes.push(data[campo].trim());
    }
  }
  const texto = partes.join(" | ").toLowerCase();
  return texto ? REGEX_MOTIVO_EXCLUSIVO.test(texto) : false;
}

function ehTimeoutMl(err) {
  if (!err) return false;
  if (err.name === "MlTimeoutError") return true;
  return err.code === "ML_TIMEOUT" || err.code === "ML_DEADLINE_EXCEEDED" || err.code === "ML_ABORTED";
}

function exigirChavesPermitidas(valores, permitidos) {
  for (const chave of Object.keys(valores)) {
    if (!permitidos.includes(chave)) throw erroEntrada(chave);
  }
}

function limparNome(valor) {
  if (typeof valor !== "string") throw erroEntrada("nome");
  const nome = valor.trim();
  if (nome.length < 1 || nome.length > 60) throw erroEntrada("nome");
  return nome;
}

function limparCodigo(valor) {
  if (valor === null || valor === undefined) return null;
  if (typeof valor !== "string") throw erroEntrada("codigo");
  const codigo = valor.trim();
  if (!codigo) return null;
  if (!REGEX_CODIGO_PARCIAL.test(codigo)) throw erroEntrada("codigo");
  return codigo;
}

function limparNumero(valor, campo, { min = null, minExclusivo = null, max = null } = {}) {
  if (typeof valor !== "number" || !Number.isFinite(valor)) throw erroEntrada(campo);
  if (min !== null && valor < min) throw erroEntrada(campo);
  if (minExclusivo !== null && valor <= minExclusivo) throw erroEntrada(campo);
  if (max !== null && valor > max) throw erroEntrada(campo);
  return valor;
}

function limparData(valor, campo) {
  if (typeof valor !== "string") throw erroEntrada(campo);
  const data = parseData(valor);
  if (!data) throw erroEntrada(campo);
  return data;
}

function tokenSearchAfter(data) {
  const p = data && ehObjeto(data.paging) ? data.paging : {};
  const t = p.searchAfter ?? p.search_after ?? (data && (data.searchAfter ?? data.search_after));
  return t !== undefined && t !== null && String(t) !== "" ? String(t) : null;
}

async function mapComConcorrencia(itens, limite, fn) {
  const resultados = new Array(itens.length);
  let proximo = 0;
  const trabalhadores = Array.from({ length: Math.min(limite, itens.length) }, async () => {
    while (proximo < itens.length) {
      const i = proximo++;
      resultados[i] = await fn(itens[i], i);
    }
  });
  await Promise.all(trabalhadores);
  return resultados;
}

function payloadCriar(entrada) {
  const corpo = {
    promotion_type: TIPO_CUPOM_ML,
    name: entrada.nome,
    sub_type: entrada.tipo === "percentual" ? "FIXED_PERCENTAGE" : "FIXED_AMOUNT",
  };
  if (entrada.tipo === "percentual") {
    corpo.fixed_percentage = entrada.valor;
    corpo.max_purchase_amount = entrada.desconto_maximo;
  } else {
    corpo.fixed_amount = entrada.valor;
  }
  corpo.min_purchase_amount = entrada.valor_minimo;
  corpo.budget = entrada.orcamento;
  corpo.start_date = diaLocalMl(entrada.inicio);
  corpo.finish_date = diaLocalMl(entrada.fim);
  if (entrada.codigo) corpo.partial_coupon_code = entrada.codigo;
  return corpo;
}

function payloadEditar(limpa, atual) {
  const corpo = { promotion_type: TIPO_CUPOM_ML };
  const tipo = atual.tipo === "percentual" || atual.tipo === "valor" ? atual.tipo : null;
  if (limpa.nome !== undefined) {
    const nomeAtual = atual.nome === null || atual.nome === undefined ? null : String(atual.nome).trim();
    if (limpa.nome !== nomeAtual) corpo.name = limpa.nome;
  }
  if (limpa.inicio !== undefined) {
    const diaAtual = atual.inicio ? diaLocalMl(atual.inicio) : null;
    const diaNovo = diaLocalMl(limpa.inicio);
    if (diaNovo !== diaAtual) corpo.start_date = diaNovo;
  }
  if (limpa.fim !== undefined) {
    const diaAtual = atual.fim ? diaLocalMl(atual.fim) : null;
    const diaNovo = diaLocalMl(limpa.fim);
    if (diaNovo !== diaAtual) corpo.finish_date = diaNovo;
  }
  if (limpa.orcamento !== undefined && limpa.orcamento !== numeroEstrito(atual.orcamento)) {
    corpo.budget = limpa.orcamento;
  }
  if (limpa.valor !== undefined && limpa.valor !== numeroEstrito(atual.valor)) {
    if (!tipo) throw erroCupons("MARKETPLACE_INDISPONIVEL");
    if (tipo === "percentual") corpo.fixed_percentage = limpa.valor;
    else corpo.fixed_amount = limpa.valor;
  }
  if (limpa.desconto_maximo !== undefined && limpa.desconto_maximo !== numeroEstrito(atual.desconto_maximo)) {
    if (!tipo) throw erroCupons("MARKETPLACE_INDISPONIVEL");
    if (tipo !== "percentual") throw erroEntrada("desconto_maximo");
    if (limpa.desconto_maximo !== null) corpo.max_purchase_amount = limpa.desconto_maximo;
  }
  if (limpa.valor_minimo !== undefined && limpa.valor_minimo !== numeroEstrito(atual.valor_minimo)) {
    corpo.min_purchase_amount = limpa.valor_minimo;
  }
  return corpo;
}

function montarAvisoIndicacao(res) {
  if (!res || typeof res !== "object") return null;
  if (res.erro_listagem === true) {
    return "Não foi possível indicar os anúncios candidatos ao cupom; confira no Mercado Livre.";
  }
  const indicados = Number.isInteger(res.indicados) ? res.indicados : 0;
  const falhas = Number.isInteger(res.falhas) ? res.falhas : 0;
  const truncado = res.truncado === true;
  if (!indicados && !falhas && !truncado) return null;
  const partes = [];
  if (indicados > 0) partes.push(`${indicados} ${indicados === 1 ? "anúncio indicado" : "anúncios indicados"}`);
  if (falhas > 0) partes.push(`${falhas} ${falhas === 1 ? "falhou" : "falharam"}`);
  if (truncado) partes.push(`lista truncada em ${LIMITE_CANDIDATOS} itens`);
  return `Indicação de anúncios ao cupom: ${partes.join(", ")}.`;
}

function createCuponsMlEscrita({
  mlFetch,
  getValidMlGrantToken,
  leitura,
  now,
  timeoutMs = TIMEOUT_PADRAO_MS,
} = {}) {
  let _mlFetch = mlFetch;
  const obterMlFetch = () => {
    if (_mlFetch === undefined) _mlFetch = require("../../utils/mlClient").mlFetch;
    return _mlFetch;
  };

  let _getValidMlGrantToken = getValidMlGrantToken;
  const obterGetValidMlGrantToken = () => {
    if (_getValidMlGrantToken === undefined) {
      _getValidMlGrantToken = require("../mlTokenService").getValidMlGrantToken;
    }
    return _getValidMlGrantToken;
  };

  let _leitura = leitura;
  const obterLeitura = () => {
    if (_leitura === undefined) _leitura = require("./cuponsMlService").cuponsMlService;
    return _leitura;
  };

  const nowMs = () => {
    const v = typeof now === "function" ? Number(now()) : Date.now();
    return Number.isFinite(v) ? v : Date.now();
  };

  const timeoutSeguro = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Number(timeoutMs)
    : TIMEOUT_PADRAO_MS;

  function validarCriar(valores) {
    if (valores !== undefined && valores !== null && !ehObjeto(valores)) throw erroEntrada(null);
    const v = ehObjeto(valores) ? valores : {};
    exigirChavesPermitidas(v, CAMPOS_CRIAR);

    const nome = limparNome(v.nome);
    const codigo = limparCodigo(v.codigo);
    const tipo = v.tipo;
    if (tipo !== "percentual" && tipo !== "valor") throw erroEntrada("tipo");

    const valor = tipo === "percentual"
      ? limparNumero(v.valor, "valor", { min: 5, max: 80 })
      : limparNumero(v.valor, "valor", { minExclusivo: 0 });

    let descontoMaximo = null;
    if (tipo === "percentual") {
      descontoMaximo = limparNumero(v.desconto_maximo, "desconto_maximo", { minExclusivo: 0 });
    } else if (v.desconto_maximo !== undefined && v.desconto_maximo !== null) {
      throw erroEntrada("desconto_maximo");
    }

    const valorMinimo = limparNumero(v.valor_minimo, "valor_minimo", { min: 0 });
    const orcamento = limparNumero(v.orcamento, "orcamento", { minExclusivo: 0 });
    const inicio = limparData(v.inicio, "inicio");
    const fim = limparData(v.fim, "fim");
    if (fim.getTime() <= inicio.getTime()) throw erroEntrada("fim");
    if (fim.getTime() <= nowMs()) throw erroEntrada("fim");

    if (tipo === "percentual") {
      if (orcamento <= descontoMaximo) throw erroEntrada("orcamento");
      if ((valor / 100) * valorMinimo >= descontoMaximo) throw erroEntrada("desconto_maximo");
    } else {
      if (valor >= valorMinimo) throw erroEntrada("valor_minimo");
      if (orcamento <= valor) throw erroEntrada("orcamento");
    }

    return {
      nome,
      codigo,
      tipo,
      valor,
      desconto_maximo: descontoMaximo,
      valor_minimo: valorMinimo,
      orcamento,
      inicio: inicio.toISOString(),
      fim: fim.toISOString(),
    };
  }

  function validarEditar(valores, cupomAtual) {
    if (!ehObjeto(valores)) throw erroEntrada(null);
    const status = ehObjeto(cupomAtual) ? cupomAtual.status_exibicao : null;
    const permitidos = status && temChave(CAMPOS_EDITAVEIS, status) ? CAMPOS_EDITAVEIS[status] : null;
    if (!permitidos) throw erroCupons("ACAO_INVALIDA");
    exigirChavesPermitidas(valores, permitidos);
    if (!Object.keys(valores).length) throw erroEntrada(null);

    const tipoAtual = cupomAtual.tipo === "percentual" || cupomAtual.tipo === "valor" ? cupomAtual.tipo : null;
    const limpa = {};
    let inicioNovo = null;
    let fimNovo = null;

    if (temChave(valores, "nome")) limpa.nome = limparNome(valores.nome);
    if (temChave(valores, "inicio")) {
      inicioNovo = limparData(valores.inicio, "inicio");
      limpa.inicio = inicioNovo.toISOString();
    }
    if (temChave(valores, "fim")) {
      fimNovo = limparData(valores.fim, "fim");
      limpa.fim = fimNovo.toISOString();
    }
    if (temChave(valores, "orcamento")) {
      limpa.orcamento = limparNumero(valores.orcamento, "orcamento", { minExclusivo: 0 });
    }
    if (temChave(valores, "valor")) {
      limpa.valor = tipoAtual === "percentual"
        ? limparNumero(valores.valor, "valor", { min: 5, max: 80 })
        : limparNumero(valores.valor, "valor", { minExclusivo: 0 });
    }
    if (temChave(valores, "desconto_maximo")) {
      if (tipoAtual === "valor") {
        if (valores.desconto_maximo !== null && valores.desconto_maximo !== undefined) throw erroEntrada("desconto_maximo");
        limpa.desconto_maximo = null;
      } else {
        limpa.desconto_maximo = limparNumero(valores.desconto_maximo, "desconto_maximo", { minExclusivo: 0 });
      }
    }
    if (temChave(valores, "valor_minimo")) {
      limpa.valor_minimo = limparNumero(valores.valor_minimo, "valor_minimo", { min: 0 });
    }

    if (status === "ativo" && limpa.orcamento !== undefined) {
      const orcamentoAtual = numeroEstrito(cupomAtual.orcamento);
      if (orcamentoAtual !== null && limpa.orcamento < orcamentoAtual) throw erroEntrada("orcamento");
    }

    if (inicioNovo || fimNovo) {
      const inicioAtual = parseData(cupomAtual.inicio);
      const fimAtual = parseData(cupomAtual.fim);
      const efetivoInicio = inicioNovo || inicioAtual;
      const efetivoFim = fimNovo || fimAtual;
      if (fimNovo) {
        if (efetivoInicio && efetivoFim.getTime() <= efetivoInicio.getTime()) throw erroEntrada("fim");
        if (efetivoFim.getTime() <= nowMs()) throw erroEntrada("fim");
      } else if (inicioNovo && efetivoFim && efetivoFim.getTime() <= inicioNovo.getTime()) {
        throw erroEntrada("inicio");
      }
    }

    if (status === "agendado") {
      const efetivo = {
        valor: limpa.valor !== undefined ? limpa.valor : numeroEstrito(cupomAtual.valor),
        desconto_maximo: limpa.desconto_maximo !== undefined ? limpa.desconto_maximo : numeroEstrito(cupomAtual.desconto_maximo),
        valor_minimo: limpa.valor_minimo !== undefined ? limpa.valor_minimo : numeroEstrito(cupomAtual.valor_minimo),
        orcamento: limpa.orcamento !== undefined ? limpa.orcamento : numeroEstrito(cupomAtual.orcamento),
      };
      const mudouValor = limpa.valor !== undefined;
      const mudouTeto = limpa.desconto_maximo !== undefined;
      const mudouMinimo = limpa.valor_minimo !== undefined;
      const mudouOrcamento = limpa.orcamento !== undefined;

      if (tipoAtual === "percentual") {
        if (efetivo.orcamento !== null && efetivo.desconto_maximo !== null && (mudouTeto || mudouOrcamento)) {
          if (efetivo.orcamento <= efetivo.desconto_maximo) {
            throw erroEntrada(mudouOrcamento ? "orcamento" : "desconto_maximo");
          }
        }
        if (efetivo.valor !== null && efetivo.valor_minimo !== null && efetivo.desconto_maximo !== null
          && (mudouValor || mudouTeto || mudouMinimo)) {
          if ((efetivo.valor / 100) * efetivo.valor_minimo >= efetivo.desconto_maximo) {
            throw erroEntrada(mudouTeto ? "desconto_maximo" : mudouMinimo ? "valor_minimo" : "valor");
          }
        }
      } else if (tipoAtual === "valor") {
        if (efetivo.valor !== null && efetivo.valor_minimo !== null && (mudouValor || mudouMinimo)) {
          if (efetivo.valor >= efetivo.valor_minimo) {
            throw erroEntrada(mudouMinimo ? "valor_minimo" : "valor");
          }
        }
        if (efetivo.valor !== null && efetivo.orcamento !== null && (mudouValor || mudouOrcamento)) {
          if (efetivo.orcamento <= efetivo.valor) {
            throw erroEntrada(mudouOrcamento ? "orcamento" : "valor");
          }
        }
      }
    }

    return limpa;
  }

  function validar(acao, valores, cupomAtual) {
    const acaoLimpa = typeof acao === "string" ? acao.trim() : "";
    if (!ACOES.includes(acaoLimpa)) throw erroCupons("ACAO_INVALIDA");
    if (acaoLimpa === "criar") return validarCriar(valores);
    if (acaoLimpa === "editar") return validarEditar(valores, cupomAtual);

    const v = valores === undefined || valores === null ? {} : valores;
    if (!ehObjeto(v)) throw erroEntrada(null);
    exigirChavesPermitidas(v, []);
    const status = ehObjeto(cupomAtual) ? cupomAtual.status_exibicao : null;
    if (acaoLimpa === "encerrar" && status && status !== "ativo") throw erroCupons("ACAO_INVALIDA");
    if (acaoLimpa === "excluir" && status && status !== "agendado") throw erroCupons("ACAO_INVALIDA");
    return {};
  }

  function validarAcessoConta(conta) {
    if (!ehObjeto(conta) || conta.marketplace !== "meli") throw erroCupons("MARKETPLACE_INCORRETO");
    if (conta.clienteId === undefined || conta.clienteId === null || conta.clienteId === "") {
      throw erroCupons("MARKETPLACE_INDISPONIVEL");
    }
    const mlUserId = conta.externalAccountId !== undefined && conta.externalAccountId !== null
      && String(conta.externalAccountId).trim() !== ""
      ? String(conta.externalAccountId).trim()
      : null;
    return { clienteId: conta.clienteId, mlUserId };
  }

  async function obterAcesso(conta) {
    const base = validarAcessoConta(conta);
    let tokenResult;
    try {
      tokenResult = await obterGetValidMlGrantToken()(base.clienteId, base.mlUserId ? { mlUserId: base.mlUserId } : {});
    } catch (err) {
      const code = err && err.code ? String(err.code) : "";
      const status = err && err.status !== undefined && err.status !== null ? Number(err.status) : null;
      if (code.startsWith("ML_GRANT") || code === "ML_TOKEN_EXPIRED" || status === 424) throw erroCupons("ML_SEM_GRANT");
      throw erroCupons("MARKETPLACE_INDISPONIVEL");
    }
    if (!tokenResult || !tokenResult.accessToken) throw erroCupons("ML_SEM_GRANT");
    return base;
  }

  function interpretarRespostaMl(resp, { cupomExclusivo = false } = {}) {
    if (!resp || typeof resp !== "object") throw erroCupons("ESCRITA_INCERTA");
    if (resp.ok) return resp;
    const status = Number(resp.status);
    if (status === 401) throw erroCupons("ML_SEM_GRANT");
    if (status === 429) throw erroCupons("MARKETPLACE_INDISPONIVEL");
    if (status >= 500) throw erroCupons("ESCRITA_INCERTA");
    if (status >= 400) {
      if (cupomExclusivo && (status === 400 || status === 403 || status === 422) && motivoRecusaExclusivoMl(resp.data)) {
        throw erroCupons("ML_CUPOM_EXCLUSIVO_RECUSADO");
      }
      const dica = dicaRecusaMl(resp.data);
      throw erroCupons("ML_RECUSOU", dica ? { dica } : undefined);
    }
    throw erroCupons("MARKETPLACE_INDISPONIVEL");
  }

  async function chamarMl(acesso, { method, path, body, cupomExclusivo = false }) {
    const fetchMl = obterMlFetch();
    const opcoes = { method, noRefresh: true, timeoutMs: timeoutSeguro };
    if (acesso.mlUserId) opcoes.mlUserId = acesso.mlUserId;
    if (body !== undefined) opcoes.body = JSON.stringify(body);
    let resp;
    try {
      resp = await fetchMl(acesso.clienteId, path, opcoes);
    } catch (err) {
      if (ehTimeoutMl(err)) {
        if (err.enviado === true) throw erroCupons("ESCRITA_INCERTA");
        throw erroCupons("MARKETPLACE_INDISPONIVEL");
      }
      const code = err && err.code ? String(err.code) : "";
      const status = err && err.status !== undefined && err.status !== null ? Number(err.status) : null;
      if (code.startsWith("ML_GRANT") || code === "ML_TOKEN_EXPIRED" || status === 424) throw erroCupons("ML_SEM_GRANT");
      throw erroCupons("ESCRITA_INCERTA");
    }
    return interpretarRespostaMl(resp, { cupomExclusivo });
  }

  async function lerCupom(conta, cupomId) {
    let resp;
    try {
      resp = await obterLeitura().detalhe(conta, cupomId);
    } catch (err) {
      if (err && err.name === "CuponsError") throw err;
      throw erroCupons("MARKETPLACE_INDISPONIVEL");
    }
    const cupom = resp && resp.cupom ? resp.cupom : null;
    if (!cupom) throw erroCupons("CUPOM_NAO_ENCONTRADO");
    return cupom;
  }

  async function existeIgual(conta, entrada) {
    const nome = ehObjeto(entrada) && typeof entrada.nome === "string" ? entrada.nome.trim().toLowerCase() : "";
    if (!nome) return false;
    let resp;
    try {
      resp = await obterLeitura().listar(conta);
    } catch (err) {
      if (err && err.name === "CuponsError") throw err;
      throw erroCupons("MARKETPLACE_INDISPONIVEL");
    }
    const cupons = resp && Array.isArray(resp.cupons) ? resp.cupons : [];
    return cupons.some((c) => c && typeof c.nome === "string" && c.nome.trim().toLowerCase() === nome);
  }

  async function relerBestEffort(conta, cupomId, avisos) {
    try {
      const cupom = await lerCupom(conta, cupomId);
      if (!cupom) {
        if (Array.isArray(avisos)) avisos.push(AVISO_RELEITURA);
        return null;
      }
      return cupom;
    } catch (_) {
      if (Array.isArray(avisos)) avisos.push(AVISO_RELEITURA);
      return null;
    }
  }

  function extrairIdCriado(resp) {
    const data = resp && resp.data;
    if (!ehObjeto(data)) return null;
    const bruto = data.id !== undefined && data.id !== null ? data.id : data.promotion_id;
    if (bruto === undefined || bruto === null) return null;
    const id = String(bruto).trim();
    return REGEX_ID_SEGURO.test(id) ? id : null;
  }

  function idCupomValido(cupomId) {
    if (typeof cupomId !== "string" && typeof cupomId !== "number") return null;
    const id = String(cupomId).trim();
    return REGEX_ID_SEGURO.test(id) ? id : null;
  }

  // [VERIFICAR AO VIVO] Indicação de candidatos um a um após criar o cupom.
  // Se o teste ao vivo mostrar que é desnecessária, esta função vira no-op.
  async function indicarTodosCandidatos(conta, promotionId) {
    const vazio = { indicados: 0, falhas: 0, truncado: false };
    const promo = typeof promotionId === "string" || typeof promotionId === "number"
      ? String(promotionId).trim()
      : "";
    if (!promo || !REGEX_ID_SEGURO.test(promo)) return { ...vazio, erro_listagem: true };

    let acesso;
    try {
      acesso = await obterAcesso(conta);
    } catch (_) {
      return { ...vazio, erro_listagem: true };
    }

    const ids = [];
    const vistos = new Set();
    let truncado = false;
    const base = `/seller-promotions/promotions/${encodeURIComponent(promo)}/items?promotion_type=${TIPO_CUPOM_ML}&app_version=v2&status_item=candidate`;
    let searchAfter = null;
    let offset = 0;

    try {
      for (let pagina = 0; pagina < MAX_PAGINAS_ITENS; pagina += 1) {
        let caminho = `${base}&limit=${LIMITE_PAGINA_ITENS}`;
        if (searchAfter) caminho += `&search_after=${encodeURIComponent(searchAfter)}`;
        else if (offset > 0) caminho += `&offset=${offset}`;
        const resp = await chamarMl(acesso, { method: "GET", path: caminho });
        const data = resp.data || {};
        const lote = Array.isArray(data) ? data : Array.isArray(data.results) ? data.results : [];
        for (const item of lote) {
          const id = ehObjeto(item) && item.id !== undefined && item.id !== null ? String(item.id).trim() : "";
          if (!id || vistos.has(id)) continue;
          if (ids.length >= LIMITE_CANDIDATOS) {
            truncado = true;
            break;
          }
          vistos.add(id);
          ids.push(id);
        }
        if (truncado) break;

        const token = tokenSearchAfter(data);
        const paging = data && ehObjeto(data.paging) ? data.paging : null;
        const total = paging ? numeroFinito(paging.total) : null;
        const continuarPorCursor = Boolean(token && lote.length);
        const continuarPorOffset = !searchAfter && total !== null && lote.length > 0 && offset + lote.length < total;

        if (ids.length >= LIMITE_CANDIDATOS) {
          truncado = continuarPorCursor || continuarPorOffset;
          break;
        }
        if (continuarPorCursor || continuarPorOffset) {
          if (pagina === MAX_PAGINAS_ITENS - 1) {
            truncado = true;
            break;
          }
          if (continuarPorCursor) searchAfter = token;
          else offset += lote.length;
          continue;
        }
        break;
      }
    } catch (_) {
      return { ...vazio, erro_listagem: true };
    }

    let indicados = 0;
    let falhas = 0;
    await mapComConcorrencia(ids, CONCORRENCIA_CANDIDATOS, async (itemId) => {
      try {
        await chamarMl(acesso, {
          method: "POST",
          path: `/seller-promotions/items/${encodeURIComponent(itemId)}?app_version=v2`,
          body: { promotion_id: promo, promotion_type: TIPO_CUPOM_ML },
        });
        indicados += 1;
      } catch (_) {
        falhas += 1;
      }
    });
    return { indicados, falhas, truncado };
  }

  async function executarCriar(conta, entrada) {
    const limpa = validarCriar(entrada);
    const acesso = await obterAcesso(conta);
    const resp = await chamarMl(acesso, {
      method: "POST",
      path: "/seller-promotions/promotions?app_version=v2",
      body: payloadCriar(limpa),
    });
    const cupomId = extrairIdCriado(resp);
    if (!cupomId) throw erroCupons("ESCRITA_INCERTA");

    const avisos = [];
    const indicacao = await indicarTodosCandidatos(conta, cupomId);
    const avisoIndicacao = montarAvisoIndicacao(indicacao);
    if (avisoIndicacao) avisos.push(avisoIndicacao);
    const cupom = await relerBestEffort(conta, cupomId, avisos);
    return { cupomId, cupom, avisos };
  }

  async function executarEditar(conta, entrada, cupomId) {
    const atual = await lerCupom(conta, cupomId);
    const limpa = validarEditar(entrada, atual);
    const corpo = payloadEditar(limpa, atual);
    const campos = Object.keys(corpo).filter((k) => k !== "promotion_type");
    if (!campos.length) return { cupomId, cupom: atual, avisos: [] };

    const acesso = await obterAcesso(conta);
    await chamarMl(acesso, {
      method: "PUT",
      path: `/seller-promotions/promotions/${encodeURIComponent(cupomId)}?app_version=v2`,
      body: corpo,
      cupomExclusivo: ehCupomExclusivo(atual),
    });
    const avisos = [];
    const cupom = await relerBestEffort(conta, cupomId, avisos);
    return { cupomId, cupom, avisos };
  }

  async function executarEncerrar(conta, cupomId) {
    const atual = await lerCupom(conta, cupomId);
    const acesso = await obterAcesso(conta);
    // [VERIFICAR AO VIVO] encerrar = PUT finish_date = agora (sem pausa).
    await chamarMl(acesso, {
      method: "PUT",
      path: `/seller-promotions/promotions/${encodeURIComponent(cupomId)}?app_version=v2`,
      body: { promotion_type: TIPO_CUPOM_ML, finish_date: formatarAgoraMl(nowMs()) },
      cupomExclusivo: ehCupomExclusivo(atual),
    });
    const avisos = [];
    const cupom = await relerBestEffort(conta, cupomId, avisos);
    return { cupomId, cupom, avisos };
  }

  async function executarExcluir(conta, cupomId) {
    const atual = await lerCupom(conta, cupomId);
    const acesso = await obterAcesso(conta);
    await chamarMl(acesso, {
      method: "DELETE",
      path: `/seller-promotions/promotions/${encodeURIComponent(cupomId)}?promotion_type=${TIPO_CUPOM_ML}&app_version=v2`,
      cupomExclusivo: ehCupomExclusivo(atual),
    });
    const avisos = [];
    const cupom = await relerBestEffort(conta, cupomId, avisos);
    return { cupomId, cupom, avisos };
  }

  async function executar(conta, acao, entrada, cupomId) {
    const acaoLimpa = typeof acao === "string" ? acao.trim() : "";
    if (!ACOES.includes(acaoLimpa)) throw erroCupons("ACAO_INVALIDA");
    if (acaoLimpa === "criar") return executarCriar(conta, entrada);
    const id = idCupomValido(cupomId);
    if (!id) throw erroCupons("PARAMETRO_INVALIDO", { campo: "cupomId" });
    if (acaoLimpa === "editar") return executarEditar(conta, entrada, id);
    if (acaoLimpa === "encerrar") return executarEncerrar(conta, id);
    return executarExcluir(conta, id);
  }

  return {
    marketplace: "meli",
    CAMPOS_CRIAR,
    CAMPOS_EDITAVEIS,
    validar,
    lerCupom,
    existeIgual,
    executar,
    indicarTodosCandidatos,
  };
}

const cuponsMlEscrita = createCuponsMlEscrita();

function indicarTodosCandidatos(conta, promotionId) {
  return cuponsMlEscrita.indicarTodosCandidatos(conta, promotionId);
}

module.exports = {
  createCuponsMlEscrita,
  cuponsMlEscrita,
  indicarTodosCandidatos,
  CAMPOS_CRIAR,
  CAMPOS_EDITAVEIS,
};
