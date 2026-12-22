// Cupons Shopee — ESCRITA de vouchers (módulo voucher v2, app LIVE marketing).
//
// Adaptador da interface §E (CONTRATO Ondas 2+3): criar/editar/encerrar/excluir.
// Reutiliza a resolução de credencial/loja e a chamada do cuponsShopeeService
// (_interno): a regra do commit 5244560 (grant.shop_id === loja atual da Conta
// ANTES de decifrar) vale igual para escrita; nada é duplicado aqui.
//
// Uma ÚNICA chamada de escrita por executar, sem retry. O shopeeBusinessClient
// não distingue "enviado" de "não enviado": timeout, 5xx, resposta inválida,
// redirect e falha de rede/gateway durante o POST são tratados como
// ESCRITA_INCERTA (o cupom pode ter sido aplicado); erros claramente anteriores
// ao envio (config/parâmetro/gateway recusando antes de encaminhar) →
// MARKETPLACE_INDISPONIVEL. PATH_NOT_ALLOWED → SHOPEE_VOUCHER_NAO_LIBERADO.
// Recusa de negócio (4xx com error da Shopee) → SHOPEE_RECUSOU com dica
// traduzida (tabela F0-B P2/P3), nunca shopeeMessage nem corpo cru.
//
// Desenho: DESENHO-CUPONS.md §1, §3, §6, §8; F0-B RELATORIO P2/P3.

const { erroCupons } = require("./cuponsModelo");
const { traduzirErroShopee } = require("./cuponsShopeeService");

const PATHS_ESCRITA = Object.freeze({
  criar: "/api/v2/voucher/add_voucher",
  editar: "/api/v2/voucher/update_voucher",
  encerrar: "/api/v2/voucher/end_voucher",
  excluir: "/api/v2/voucher/delete_voucher",
});

const ACOES_ESCRITA = Object.freeze(["criar", "editar", "encerrar", "excluir"]);

// Entrada canônica (§D): Shopee não tem orçamento; limite_usos = usage_quantity.
const CAMPOS_CRIAR = Object.freeze([
  "nome", "codigo", "tipo", "valor", "desconto_maximo", "valor_minimo", "limite_usos", "inicio", "fim",
]);

// update_voucher (doc open.shopee.com, v2.voucher.update_voucher): aceita
// voucher_name, start_time, end_time, usage_quantity, min_basket_price,
// discount_amount, percentage, max_price (+ canais/itens fora da v1). Não aceita
// voucher_code, voucher_type nem reward_type → código e tipo não são editáveis.
// Em ongoing (voucher.voucher_ongoing_param_error) só voucher_name,
// usage_quantity (não diminuir), end_time (não estender) e canais/itens.
const CAMPOS_EDITAVEIS = Object.freeze({
  agendado: Object.freeze(["nome", "valor", "desconto_maximo", "valor_minimo", "limite_usos", "inicio", "fim"]),
  ativo: Object.freeze(["nome", "limite_usos", "fim"]),
});

const AVISOS_RELEITURA = Object.freeze({
  criar: "Cupom criado na Shopee, mas não foi possível reler o detalhe.",
  editar: "Cupom atualizado na Shopee, mas não foi possível reler o detalhe.",
  encerrar: "Cupom encerrado na Shopee, mas não foi possível reler o detalhe.",
  excluir: "Cupom excluído na Shopee, mas não foi possível confirmar a exclusão na releitura.",
});

const MAX_NOME = 60;
const MAX_CODIGO = 5;
const REGEX_CODIGO = /^[A-Z0-9]{1,5}$/;
const REGEX_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const SEGUNDOS_HORA = 3600;
const MESES_MAXIMOS = 3;
const INT32_MAX = 2147483647;

// Tradução dos erros de negócio documentados (F0-B P2/P3). Só chaves estáticas:
// o erro bruto da Shopee nunca sai em mensagem/dica.
const DICAS_ERRO_VOUCHER = Object.freeze({
  "voucher.voucher_code_error": "O código deve ter de 1 a 5 caracteres, usando apenas letras e números.",
  "voucher.voucher_code_duplicate_error": "Já existe um cupom com este código na loja.",
  "voucher.voucher_start_time_error": "A data de início não pode estar no passado.",
  "voucher.voucher_time_period_error": "O fim precisa ser pelo menos 1 hora depois do início.",
  "voucher.voucher_end_time_error": "A validade do cupom não pode passar de 3 meses.",
  "voucher.voucher_over_limit": "A loja já atingiu o limite de 1000 cupons agendados ou ativos.",
  "voucher.voucher_min_price_error": "O valor mínimo de compra precisa ser maior que o desconto (ou zero).",
  "voucher.percentage_low_quality_error": "O percentual de desconto está abaixo do mínimo aceito pela Shopee para esta loja.",
  "voucher.fix_amount_low_qualtiy_errorr": "O valor de desconto está abaixo do mínimo aceito pela Shopee para esta loja.",
  "voucher.voucher_max_discount_low_quality": "O teto de desconto precisa ser maior que o percentual aplicado sobre o valor mínimo de compra.",
  "voucher.voucher_coin_error": "A Shopee não permite criar cupom de moedas por esta API.",
  "voucher.voucher_display_channel_error": "Os canais de exibição informados não são válidos para a Shopee.",
  "voucher.operate_voucher_permission_error": "Este cupom foi criado pela Shopee e não pode ser alterado pela integração.",
  "voucher.voucher_ongoing_param_error": "Cupom ativo só aceita alterar nome, quantidade de usos (aumentar), fim (encurtar) e canais/itens.",
  "voucher.voucher_end_time_reduce_error": "Cupom ativo: o fim só pode ser encurtado.",
  "voucher.voucher_quantity_reduce_error": "Cupom ativo: a quantidade de usos só pode aumentar.",
  "voucher.end_voucher_status_error": "Só é possível encerrar um cupom ativo.",
  "voucher.update_end_voucher_error": "Cupom expirado não pode ser encerrado.",
  "voucher.delete_voucher_error": "Só é possível excluir um cupom agendado.",
  "voucher.voucher_not_exist": "Cupom não encontrado na loja.",
  "common.error_not_found": "Cupom não encontrado na loja.",
  "error_param": "A Shopee recusou os parâmetros enviados. Confira os dados do cupom.",
  "voucher.voucher_item_duplication_error": "Há itens repetidos na lista.",
  "voucher.voucher_item_count_limit_error": "A lista de itens passou do limite da Shopee.",
  "voucher.voucher_item_not_exist": "Há item inexistente na lista.",
  "voucher.voucher_item_status_error": "Há item fora do status normal.",
  "voucher.voucher_item_stock_error": "Há item sem estoque.",
  "voucher.voucher_btoc_item_blocked_error": "Há item B2C/FBS bloqueado para cupom.",
  "voucher.voucher_item_blocked_from_promotion_error": "Há item bloqueado para promoção.",
});

const DICAS_DIAGNOSTICO = Object.freeze({
  IP_NAO_PERMITIDO: "IP de saída recusado pela Shopee: confira a allowlist de IP do app no Open Platform.",
  ASSINATURA_RECUSADA: "Assinatura recusada pela Shopee: confira Partner ID/Key do app LIVE.",
  TIMESTAMP_RECUSADO: "Timestamp recusado pela Shopee: relógio do servidor fora do horário.",
  LIMITE_DE_CHAMADAS: "Limite de chamadas da Shopee atingido: tente mais tarde.",
  LOJA_EM_FERIAS: "A loja está em modo férias na Shopee.",
  LOJA_INATIVA: "A loja está inativa ou bloqueada na Shopee.",
});

const DICA_GENERICA_RECUSA = "A Shopee recusou a operação; confira os dados e o estado do cupom.";

function ehCuponsError(err) {
  return Boolean(err) && err.name === "CuponsError";
}

function entradaInvalida(campo, dica) {
  return erroCupons("ENTRADA_INVALIDA", { campo, dica });
}

function objetoSimples(valor) {
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) return false;
  const proto = Object.getPrototypeOf(valor);
  return proto === Object.prototype || proto === null;
}

function exigirObjeto(valor, campo = "valores") {
  if (!objetoSimples(valor)) throw entradaInvalida(campo, "Os valores do cupom devem ser um objeto.");
  return valor;
}

function temCampo(objeto, campo) {
  return Object.prototype.hasOwnProperty.call(objeto, campo);
}

function textoDeErroShopee(err) {
  return String((err && err.shopeeError) || "").toLowerCase();
}

// ── validação (entrada canônica limpa, whitelist) ──────────────────────────

function validarNome(bruto) {
  if (typeof bruto !== "string") throw entradaInvalida("nome", "Informe o nome do cupom.");
  const nome = bruto.trim();
  if (nome.length < 1 || nome.length > MAX_NOME) {
    throw entradaInvalida("nome", `O nome deve ter de 1 a ${MAX_NOME} caracteres.`);
  }
  return nome;
}

function validarCodigo(bruto) {
  if (typeof bruto !== "string") throw entradaInvalida("codigo", "Informe o código do cupom.");
  const codigo = bruto.trim().toUpperCase();
  if (!REGEX_CODIGO.test(codigo)) {
    throw entradaInvalida("codigo", `O código deve ter de 1 a ${MAX_CODIGO} caracteres, usando apenas letras e números.`);
  }
  return codigo;
}

function validarTipo(bruto) {
  if (bruto !== "valor" && bruto !== "percentual") {
    throw entradaInvalida("tipo", "O tipo deve ser valor ou percentual.");
  }
  return bruto;
}

function validarValor(bruto, tipo) {
  if (typeof bruto !== "number" || !Number.isFinite(bruto) || bruto <= 0) {
    throw entradaInvalida("valor", "O valor do desconto deve ser um número maior que zero.");
  }
  if (tipo === "percentual" && (!Number.isInteger(bruto) || bruto > 100)) {
    throw entradaInvalida("valor", "O percentual deve ser um número inteiro entre 1 e 100.");
  }
  return bruto;
}

function validarValorMinimo(bruto) {
  if (typeof bruto !== "number" || !Number.isFinite(bruto) || bruto < 0) {
    throw entradaInvalida("valor_minimo", "O valor mínimo de compra deve ser um número maior ou igual a zero.");
  }
  return bruto;
}

function validarLimiteUsos(bruto) {
  if (typeof bruto !== "number" || !Number.isSafeInteger(bruto) || bruto <= 0 || bruto > INT32_MAX) {
    throw entradaInvalida("limite_usos", "A quantidade de usos deve ser um número inteiro positivo.");
  }
  return bruto;
}

function validarDescontoMaximo(bruto, tipo) {
  if (tipo === "valor") {
    if (bruto !== null && bruto !== undefined) {
      throw entradaInvalida("desconto_maximo", "O teto de desconto só se aplica a cupom percentual.");
    }
    return null;
  }
  if (typeof bruto !== "number" || !Number.isFinite(bruto) || bruto <= 0) {
    throw entradaInvalida("desconto_maximo", "Cupom percentual exige um teto de desconto maior que zero.");
  }
  return bruto;
}

function validarDataIso(bruto, campo) {
  if (typeof bruto !== "string" || !REGEX_ISO.test(bruto.trim())) {
    throw entradaInvalida(campo, "Informe a data em ISO-8601 com fuso horário.");
  }
  const ms = Date.parse(bruto.trim());
  if (!Number.isFinite(ms)) throw entradaInvalida(campo, "Data inválida.");
  const segundos = Math.floor(ms / 1000);
  return { iso: new Date(segundos * 1000).toISOString(), segundos };
}

// Soma meses de calendário (UTC) com ajuste para o último dia do mês-alvo.
function adicionarMesesSegundos(segundos, meses) {
  const d = new Date(segundos * 1000);
  const alvo = new Date(Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth() + meses,
    1,
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds()
  ));
  const ultimoDia = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  alvo.setUTCDate(Math.min(d.getUTCDate(), ultimoDia));
  return Math.floor(alvo.getTime() / 1000);
}

function conferirPeriodo(inicio, fim) {
  if (fim.segundos - inicio.segundos < SEGUNDOS_HORA) {
    throw entradaInvalida("fim", "O fim precisa ser pelo menos 1 hora depois do início.");
  }
  if (fim.segundos > adicionarMesesSegundos(inicio.segundos, MESES_MAXIMOS)) {
    throw entradaInvalida("fim", "A validade do cupom não pode passar de 3 meses.");
  }
}

// Regras de valor da doc: min_basket_price (se ≠ 0) > discount_amount; percentual
// exige max_price > percentage * min_basket_price * 0.01 (voucher_max_discount_low_quality).
function conferirRegrasDeValor(tipo, valor, valorMinimo, descontoMaximo, camposAlterados) {
  const alterado = (campo) => camposAlterados.includes(campo);
  if (tipo === "valor") {
    if (valorMinimo !== 0 && valorMinimo <= valor) {
      const campo = alterado("valor") && !alterado("valor_minimo") ? "valor" : "valor_minimo";
      throw entradaInvalida(campo, "O valor mínimo de compra precisa ser maior que o desconto.");
    }
    return;
  }
  if (typeof descontoMaximo !== "number" || !Number.isFinite(descontoMaximo) || descontoMaximo <= 0) {
    throw entradaInvalida("desconto_maximo", "Cupom percentual exige um teto de desconto.");
  }
  if (!(descontoMaximo * 100 > valor * valorMinimo)) {
    let campo = "valor_minimo";
    if (alterado("desconto_maximo")) campo = "desconto_maximo";
    else if (alterado("valor") && !alterado("valor_minimo")) campo = "valor";
    throw entradaInvalida(campo, "O teto de desconto precisa ser maior que o percentual aplicado sobre o valor mínimo de compra.");
  }
}

function validarCriar(valores, agoraMs) {
  const bruto = exigirObjeto(valores);
  for (const chave of Object.keys(bruto)) {
    if (!CAMPOS_CRIAR.includes(chave)) throw entradaInvalida(chave, "Campo não aceito na criação do cupom.");
  }
  const nome = validarNome(bruto.nome);
  const codigo = validarCodigo(bruto.codigo);
  const tipo = validarTipo(bruto.tipo);
  const valor = validarValor(bruto.valor, tipo);
  const valorMinimo = validarValorMinimo(bruto.valor_minimo);
  const descontoMaximo = validarDescontoMaximo(bruto.desconto_maximo, tipo);
  const limiteUsos = validarLimiteUsos(bruto.limite_usos);
  const inicio = validarDataIso(bruto.inicio, "inicio");
  const fim = validarDataIso(bruto.fim, "fim");
  if (inicio.segundos <= Math.floor(agoraMs / 1000)) {
    throw entradaInvalida("inicio", "A data de início precisa estar no futuro.");
  }
  conferirPeriodo(inicio, fim);
  conferirRegrasDeValor(tipo, valor, valorMinimo, descontoMaximo, ["valor", "valor_minimo", "desconto_maximo"]);
  return {
    nome,
    codigo,
    tipo,
    valor,
    desconto_maximo: descontoMaximo,
    valor_minimo: valorMinimo,
    limite_usos: limiteUsos,
    inicio: inicio.iso,
    fim: fim.iso,
  };
}

function ordenarCampos(objeto, ordem) {
  const out = {};
  for (const campo of ordem) {
    if (temCampo(objeto, campo)) out[campo] = objeto[campo];
  }
  return out;
}

function validarEditar(valores, cupomAtual, agoraMs) {
  const bruto = exigirObjeto(valores);
  if (!objetoSimples(cupomAtual)) throw erroCupons("ACAO_INVALIDA");
  if (cupomAtual.criado_pela_plataforma === true || cupomAtual.somente_leitura === true) {
    throw erroCupons("ACAO_INVALIDA");
  }
  const status = cupomAtual.status_exibicao;
  const permitidos = CAMPOS_EDITAVEIS[status];
  if (!permitidos) throw erroCupons("ACAO_INVALIDA");
  const tipo = cupomAtual.tipo;
  if (tipo !== "valor" && tipo !== "percentual") throw erroCupons("ACAO_INVALIDA");

  const chaves = Object.keys(bruto);
  if (chaves.length === 0) throw entradaInvalida("valores", "Informe ao menos um campo para editar.");
  for (const chave of chaves) {
    if (!permitidos.includes(chave)) {
      const dica = status === "ativo" && CAMPOS_CRIAR.includes(chave)
        ? "Campo não editável com o cupom ativo."
        : "Campo não editável para este cupom.";
      throw entradaInvalida(chave, dica);
    }
  }

  const agoraSegundos = Math.floor(agoraMs / 1000);
  const limpo = {};

  if (status === "agendado") {
    if (temCampo(bruto, "nome")) limpo.nome = validarNome(bruto.nome);
    if (temCampo(bruto, "valor")) limpo.valor = validarValor(bruto.valor, tipo);
    if (temCampo(bruto, "valor_minimo")) limpo.valor_minimo = validarValorMinimo(bruto.valor_minimo);
    if (temCampo(bruto, "desconto_maximo")) limpo.desconto_maximo = validarDescontoMaximo(bruto.desconto_maximo, tipo);
    if (temCampo(bruto, "limite_usos")) limpo.limite_usos = validarLimiteUsos(bruto.limite_usos);
    if (temCampo(bruto, "inicio")) {
      const inicio = validarDataIso(bruto.inicio, "inicio");
      if (inicio.segundos <= agoraSegundos) {
        throw entradaInvalida("inicio", "A data de início precisa estar no futuro.");
      }
      limpo.inicio = inicio.iso;
    }
    if (temCampo(bruto, "fim")) limpo.fim = validarDataIso(bruto.fim, "fim").iso;

    const mudouValor = temCampo(bruto, "valor") || temCampo(bruto, "valor_minimo") || temCampo(bruto, "desconto_maximo");
    if (mudouValor) {
      const valorFinal = temCampo(bruto, "valor") ? limpo.valor : cupomAtual.valor;
      const minimoFinal = temCampo(bruto, "valor_minimo") ? limpo.valor_minimo : cupomAtual.valor_minimo;
      const tetoFinal = temCampo(bruto, "desconto_maximo") ? limpo.desconto_maximo : cupomAtual.desconto_maximo;
      if (typeof valorFinal !== "number" || !Number.isFinite(valorFinal) || valorFinal <= 0) {
        throw entradaInvalida("valor", "Não foi possível validar o valor atual do cupom.");
      }
      if (typeof minimoFinal !== "number" || !Number.isFinite(minimoFinal) || minimoFinal < 0) {
        throw entradaInvalida("valor_minimo", "Não foi possível validar o valor mínimo atual do cupom.");
      }
      conferirRegrasDeValor(tipo, valorFinal, minimoFinal, tetoFinal, chaves);
    }

    if (temCampo(bruto, "inicio") || temCampo(bruto, "fim")) {
      const inicioFinal = temCampo(bruto, "inicio") ? limpo.inicio : cupomAtual.inicio;
      const fimFinal = temCampo(bruto, "fim") ? limpo.fim : cupomAtual.fim;
      if (!inicioFinal || !fimFinal) {
        throw entradaInvalida(temCampo(bruto, "inicio") ? "inicio" : "fim", "Não foi possível comparar as datas com o cupom atual.");
      }
      conferirPeriodo(validarDataIso(inicioFinal, "inicio"), validarDataIso(fimFinal, "fim"));
    }
    return ordenarCampos(limpo, permitidos);
  }

  // ativo: só nome, limite_usos (não diminuir) e fim (não estender, no futuro).
  if (temCampo(bruto, "nome")) limpo.nome = validarNome(bruto.nome);
  if (temCampo(bruto, "limite_usos")) {
    const novoLimite = validarLimiteUsos(bruto.limite_usos);
    const atual = cupomAtual.limite_usos;
    if (typeof atual !== "number" || !Number.isFinite(atual)) {
      throw entradaInvalida("limite_usos", "Não foi possível comparar com a quantidade de usos atual.");
    }
    if (novoLimite < atual) {
      throw entradaInvalida("limite_usos", "Cupom ativo: a quantidade de usos só pode aumentar.");
    }
    limpo.limite_usos = novoLimite;
  }
  if (temCampo(bruto, "fim")) {
    const novoFim = validarDataIso(bruto.fim, "fim");
    const fimAtualMs = cupomAtual.fim ? Date.parse(cupomAtual.fim) : NaN;
    if (!Number.isFinite(fimAtualMs)) {
      throw entradaInvalida("fim", "Não foi possível comparar com o fim atual do cupom.");
    }
    if (novoFim.segundos > Math.floor(fimAtualMs / 1000)) {
      throw entradaInvalida("fim", "Cupom ativo: o fim só pode ser encurtado.");
    }
    if (novoFim.segundos <= agoraSegundos) {
      throw entradaInvalida("fim", "O novo fim precisa estar no futuro; para encerrar agora use Encerrar.");
    }
    if (!cupomAtual.inicio) throw entradaInvalida("fim", "Não foi possível comparar as datas com o cupom atual.");
    conferirPeriodo(validarDataIso(cupomAtual.inicio, "inicio"), novoFim);
    limpo.fim = novoFim.iso;
  }
  return ordenarCampos(limpo, permitidos);
}

function validarSemCampos(valores, cupomAtual, acao) {
  const bruto = exigirObjeto(valores);
  const chaves = Object.keys(bruto);
  if (chaves.length) throw entradaInvalida(chaves[0], "Esta ação não aceita campos.");
  if (!objetoSimples(cupomAtual)) throw erroCupons("ACAO_INVALIDA");
  if (cupomAtual.criado_pela_plataforma === true || cupomAtual.somente_leitura === true) {
    throw erroCupons("ACAO_INVALIDA");
  }
  const esperado = acao === "encerrar" ? "ativo" : "agendado";
  if (cupomAtual.status_exibicao !== esperado) {
    throw erroCupons("ACAO_INVALIDA", {
      dica: acao === "encerrar" ? "Só é possível encerrar um cupom ativo." : "Só é possível excluir um cupom agendado.",
    });
  }
  return {};
}

// ── payloads (params exatos da doc) ────────────────────────────────────────

function segundosDeIso(iso) {
  return Math.floor(Date.parse(iso) / 1000);
}

function paramsCriar(entrada) {
  const params = {
    voucher_name: entrada.nome,
    voucher_code: entrada.codigo,
    start_time: segundosDeIso(entrada.inicio),
    end_time: segundosDeIso(entrada.fim),
    voucher_type: 1,
    reward_type: entrada.tipo === "valor" ? 1 : 2,
    usage_quantity: entrada.limite_usos,
    min_basket_price: entrada.valor_minimo,
  };
  if (entrada.tipo === "valor") {
    params.discount_amount = entrada.valor;
  } else {
    params.percentage = entrada.valor;
    params.max_price = entrada.desconto_maximo;
  }
  return params;
}

function paramsEditar(voucherId, entrada, cupomAtual) {
  const params = { voucher_id: voucherId };
  if (temCampo(entrada, "nome")) params.voucher_name = entrada.nome;
  if (temCampo(entrada, "valor")) {
    if (cupomAtual.tipo === "valor") params.discount_amount = entrada.valor;
    else params.percentage = entrada.valor;
  }
  if (temCampo(entrada, "desconto_maximo") && cupomAtual.tipo === "percentual") {
    params.max_price = entrada.desconto_maximo;
  }
  if (temCampo(entrada, "valor_minimo")) params.min_basket_price = entrada.valor_minimo;
  if (temCampo(entrada, "limite_usos")) params.usage_quantity = entrada.limite_usos;
  if (temCampo(entrada, "inicio")) params.start_time = segundosDeIso(entrada.inicio);
  if (temCampo(entrada, "fim")) params.end_time = segundosDeIso(entrada.fim);
  return params;
}

// ── tradução de erros da escrita ───────────────────────────────────────────

function dicaVoucherDoErro(err) {
  const chave = typeof err.shopeeError === "string" ? err.shopeeError.trim().toLowerCase() : "";
  if (chave && Object.prototype.hasOwnProperty.call(DICAS_ERRO_VOUCHER, chave)) return DICAS_ERRO_VOUCHER[chave];
  return null;
}

function dicaDoErroShopee(err) {
  const dicaVoucher = dicaVoucherDoErro(err);
  if (dicaVoucher) return dicaVoucher;
  const diag = err.diagnostico;
  if (diag && Object.prototype.hasOwnProperty.call(DICAS_DIAGNOSTICO, diag)) return DICAS_DIAGNOSTICO[diag];
  return DICA_GENERICA_RECUSA;
}

// O shopeeBusinessClient não sinaliza "enviado": timeout, 5xx, resposta
// inválida, redirect e falha de rede/gateway depois do POST são ambíguos.
// Códigos de gateway que claramente recusam ANTES de encaminhar ficam de fora.
function ehIncerto(err) {
  if (!err || err.name !== "ShopeeBusinessError") return false;
  if (err.code === "SHOPEE_API_TIMEOUT" || err.code === "SHOPEE_API_UPSTREAM_5XX"
    || err.code === "SHOPEE_API_RESPOSTA_INVALIDA" || err.code === "SHOPEE_API_REDIRECT_BLOQUEADO") {
    return true;
  }
  if (err.code === "SHOPEE_API_GATEWAY") {
    const gw = err.gatewayCode;
    if (gw === "PATH_NOT_ALLOWED" || gw === "AUTH_INVALID" || gw === "METHOD_NOT_ALLOWED"
      || gw === "UPSTREAM_4XX" || gw === "SHOPEE_GATEWAY_ENVELOPE_INVALIDO"
      || gw === "SHOPEE_GATEWAY_NAO_CONFIGURADO") {
      return false;
    }
    return true;
  }
  return false;
}

// ShopeeBusinessError → CuponsError para ESCRITA. Recusa 4xx de negócio nunca é
// ambígua; PATH/permissão/token/config reutilizam a tradução da leitura.
function traduzirErroEscrita(err) {
  if (!err || err.name !== "ShopeeBusinessError") return erroCupons("MARKETPLACE_INDISPONIVEL");
  if (err.code === "SHOPEE_API_RECUSOU") {
    // Erro de negócio conhecido da tabela vem ANTES: operate_voucher_permission_error
    // contém "permission" mas é cupom da Shopee, não permissão do app.
    const dicaVoucher = dicaVoucherDoErro(err);
    if (dicaVoucher) return erroCupons("SHOPEE_RECUSOU", { dica: dicaVoucher });
    if (err.diagnostico === "SEM_PERMISSAO" || textoDeErroShopee(err).includes("permission")) {
      return erroCupons("SHOPEE_SEM_PERMISSAO_VOUCHER");
    }
    if (err.diagnostico === "TOKEN_RECUSADO") return erroCupons("SHOPEE_TOKEN_EXPIRADO");
    return erroCupons("SHOPEE_RECUSOU", { dica: dicaDoErroShopee(err) });
  }
  if (ehIncerto(err)) return erroCupons("ESCRITA_INCERTA");
  return traduzirErroShopee(err);
}

function idDaResposta(resposta) {
  const dados = resposta && resposta.response;
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) return null;
  const bruto = dados.voucher_id;
  if (typeof bruto === "number" && Number.isSafeInteger(bruto) && bruto > 0) return bruto;
  if (typeof bruto === "string" && /^\d{1,20}$/.test(bruto.trim())) {
    const numero = Number(bruto.trim());
    if (Number.isSafeInteger(numero) && numero > 0) return numero;
  }
  return null;
}

async function chamarEscrita(chamarClient, credencial, requisicao) {
  try {
    return await chamarClient(credencial, requisicao);
  } catch (err) {
    if (ehCuponsError(err)) throw err;
    throw traduzirErroEscrita(err);
  }
}

// ── fábrica ────────────────────────────────────────────────────────────────

function createCuponsShopeeEscrita({
  leitura,
  resolverCredencial,
  chamarClient,
  now = Date.now,
} = {}) {
  let _leitura = leitura;
  const obterLeitura = () => {
    if (_leitura === undefined) _leitura = require("./cuponsShopeeService").cuponsShopeeService;
    return _leitura;
  };

  // Reaproveita a resolução de credencial/loja e a chamada crua do serviço de
  // leitura; injeções diretas (testes) têm prioridade.
  function obterInterno() {
    const leituraAtual = obterLeitura();
    const interno = leituraAtual && leituraAtual._interno ? leituraAtual._interno : {};
    return {
      resolverCredencial: resolverCredencial || interno.resolverCredencial,
      chamarClient: chamarClient || interno.chamarClient,
    };
  }

  function validar(acao, valores, cupomAtual) {
    if (!ACOES_ESCRITA.includes(acao)) throw erroCupons("ACAO_INVALIDA");
    const agoraMs = now();
    if (acao === "criar") return validarCriar(valores, agoraMs);
    if (acao === "editar") return validarEditar(valores, cupomAtual, agoraMs);
    return validarSemCampos(valores, cupomAtual, acao);
  }

  async function lerCupom(conta, cupomId) {
    const resultado = await obterLeitura().detalhe(conta, cupomId);
    if (!resultado || !resultado.cupom) throw erroCupons("CUPOM_NAO_ENCONTRADO");
    return resultado.cupom;
  }

  async function existeIgual(conta, entrada) {
    const codigo = entrada && typeof entrada === "object" && typeof entrada.codigo === "string"
      ? entrada.codigo.trim().toUpperCase()
      : "";
    if (!codigo) return false;
    const resultado = await obterLeitura().listar(conta);
    const cupons = resultado && Array.isArray(resultado.cupons) ? resultado.cupons : [];
    return cupons.some((cupom) => cupom && typeof cupom.codigo === "string"
      && cupom.codigo.trim().toUpperCase() === codigo);
  }

  async function relerAposOk(conta, cupomId, acao) {
    try {
      return { cupom: await lerCupom(conta, cupomId), avisos: [] };
    } catch (err) {
      if (acao === "excluir" && ehCuponsError(err) && err.code === "CUPOM_NAO_ENCONTRADO") {
        return { cupom: null, avisos: [] };
      }
      return { cupom: null, avisos: [AVISOS_RELEITURA[acao]] };
    }
  }

  async function executar(conta, acao, entrada, cupomId) {
    if (!ACOES_ESCRITA.includes(acao)) throw erroCupons("ACAO_INVALIDA");
    const interno = obterInterno();
    if (typeof interno.resolverCredencial !== "function" || typeof interno.chamarClient !== "function") {
      throw erroCupons("MARKETPLACE_INDISPONIVEL");
    }

    if (acao === "criar") {
      const limpa = validar("criar", entrada, null);
      const credencial = await interno.resolverCredencial(conta);
      const resposta = await chamarEscrita(interno.chamarClient, credencial, {
        method: "POST",
        path: PATHS_ESCRITA.criar,
        params: paramsCriar(limpa),
      });
      const novoId = idDaResposta(resposta);
      if (novoId === null) throw erroCupons("ESCRITA_INCERTA");
      const relido = await relerAposOk(conta, String(novoId), "criar");
      return { cupomId: String(novoId), cupom: relido.cupom, avisos: relido.avisos };
    }

    // editar/encerrar/excluir: relê ao vivo (valida id e estado) antes de enviar.
    const cupomAtual = await lerCupom(conta, cupomId);
    const limpa = validar(acao, entrada, cupomAtual);
    const id = Number(cupomAtual.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw erroCupons("CUPOM_NAO_ENCONTRADO");

    let requisicao;
    if (acao === "editar") {
      requisicao = { method: "POST", path: PATHS_ESCRITA.editar, params: paramsEditar(id, limpa, cupomAtual) };
    } else if (acao === "encerrar") {
      requisicao = { method: "POST", path: PATHS_ESCRITA.encerrar, params: { voucher_id: id } };
    } else {
      requisicao = { method: "POST", path: PATHS_ESCRITA.excluir, params: { voucher_id: id } };
    }

    const credencial = await interno.resolverCredencial(conta);
    await chamarEscrita(interno.chamarClient, credencial, requisicao);
    const relido = await relerAposOk(conta, String(id), acao);
    return { cupomId: String(id), cupom: relido.cupom, avisos: relido.avisos };
  }

  return {
    marketplace: "shopee",
    CAMPOS_CRIAR,
    CAMPOS_EDITAVEIS,
    validar,
    lerCupom,
    existeIgual,
    executar,
  };
}

const cuponsShopeeEscrita = createCuponsShopeeEscrita();

module.exports = {
  createCuponsShopeeEscrita,
  cuponsShopeeEscrita,
  PATHS_ESCRITA,
  CAMPOS_CRIAR,
  CAMPOS_EDITAVEIS,
  traduzirErroEscrita,
  DICAS_ERRO_VOUCHER,
};
