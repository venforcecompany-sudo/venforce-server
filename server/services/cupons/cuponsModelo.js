// Cupons (ML + Shopee) — contrato comum. Fonte única do modelo de cupom que
// sai para o Portal, da máquina de estados → ações e do erro de domínio.
// Os serviços por marketplace (cuponsMlService / cuponsShopeeService) montam
// o cupom SEMPRE por montarCupom(): só campos da whitelist saem, ausente é
// null (nunca 0) e as ações vêm de acoesPara().
// Desenho: C:/Users/vicap/venforce-cupons/DESENHO-CUPONS.md §2, §3, §8.

const MARKETPLACES = Object.freeze(["meli", "shopee"]);
const STATUS_EXIBICAO = Object.freeze(["agendado", "ativo", "encerrado", "excluido", "desconhecido"]);
const ACOES = Object.freeze(["editar", "encerrar", "excluir"]);

// ADENDO 2 (21/12) + ADENDO 5 (22/12): audiência do cupom. No modelo genérico
// (Shopee), só "todos" (cupom comum, com ou sem código) é gerenciável; qualquer
// outra audiência — inclusive desconhecida/ausente (null) — é SOMENTE LEITURA.
// No ML, a regra de escrita é a de aplicarRegraEscritaMl (§A): qualquer cupom
// SELLER_COUPON_CAMPAIGN que não seja criado pela plataforma é gerenciável,
// inclusive os de audiência exclusiva (com confirmação reforçada).
const AUDIENCIAS = Object.freeze([
  "todos", "carrinho_abandonado", "novos_seguidores", "seguidores", "recompra",
  "live", "video", "afiliados", "desconhecida",
]);
// Valor bruto do marketplace (minúsculo, sem espaços) → audiência do modelo.
const MAPA_AUDIENCIA = Object.freeze({
  // Luna Onda 1 #3: só aliases mínimos viram "todos" (habilita escrita no modelo
  // genérico). Nenhum está confirmado na API pública: "all" é o literal mais
  // provável [VERIFICAR AO VIVO na Fase 4]; qualquer outro valor cai em
  // "desconhecida" (somente leitura no modelo genérico; no ML vale a regra §A).
  all: "todos", todos: "todos",
  abandoned_cart: "carrinho_abandonado", abandoned_carts: "carrinho_abandonado", cart_abandonment: "carrinho_abandonado",
  new_followers: "novos_seguidores", new_follower: "novos_seguidores",
  followers: "seguidores", follower: "seguidores",
  repurchase: "recompra", recurrent_buyers: "recompra", returning_buyers: "recompra", repeat_buyers: "recompra", buy_again: "recompra",
  live: "live", live_streaming: "live", live_shopping: "live",
  video: "video", videos: "video", clips: "video",
  affiliates: "afiliados", affiliate: "afiliados",
});
const MOTIVO_SOMENTE_LEITURA = Object.freeze({
  audiencia: "Cupom exclusivo: criar e gerenciar no Seller Center do marketplace.",
  plataforma: "Cupom criado pelo marketplace: não pode ser alterado pela integração.",
  // Legado (ADENDO 3 c, substituído pelo ADENDO 5 §A): não é mais atribuído
  // pela regra de escrita do ML; mantido apenas para compatibilidade de chave.
  seller_center: "Cupom não criado pela VenForce: gerenciar no Seller Center do Mercado Livre.",
});

// Decisão do Vitor (ADENDO 1, D1=A): sem "pausar"/"retomar"/"gerenciar itens".
const ACOES_POR_STATUS = Object.freeze({
  agendado: Object.freeze(["editar", "excluir"]),
  ativo: Object.freeze(["editar", "encerrar"]),
  encerrado: Object.freeze([]),
  excluido: Object.freeze([]),
  desconhecido: Object.freeze([]),
});

const ERROS = Object.freeze({
  CONTA_NAO_ENCONTRADA: [404, "Conta não encontrada."],
  CONTA_NAO_SUPORTADA: [422, "Cupons não estão disponíveis para o marketplace desta conta."],
  MARKETPLACE_INCORRETO: [409, "Esta conta não é do marketplace esperado."],
  CONTA_INATIVA: [409, "Esta conta está desativada."],
  CLIENTE_INATIVO: [409, "O cliente desta conta está desativado."],
  ML_SEM_GRANT: [424, "Esta conta não está conectada ao Mercado Livre. Reconecte a conta."],
  SHOPEE_SEM_GRANT: [404, "Esta loja não tem autorização Shopee para cupons."],
  SHOPEE_GRANT_INATIVO: [409, "A autorização Shopee desta loja não está ativa. Autorize a loja de novo."],
  SHOPEE_TOKEN_EXPIRADO: [409, "A autorização Shopee desta loja expirou. Aguarde a renovação automática ou autorize de novo."],
  SHOPEE_TOKEN_ILEGIVEL: [500, "A autorização Shopee gravada não pôde ser lida. Autorize a loja de novo."],
  SHOPEE_LOJA_DIVERGENTE: [409, "A autorização Shopee é de outra loja, não da loja atual desta conta."],
  SHOPEE_NAO_CONFIGURADO: [503, "App Shopee não configurado no servidor."],
  SHOPEE_VOUCHER_NAO_LIBERADO: [503, "Cupons Shopee ainda não liberados."],
  SHOPEE_SEM_PERMISSAO_VOUCHER: [403, "O app Shopee ainda não tem permissão para cupons."],
  PARAMETRO_INVALIDO: [400, "Parâmetro inválido."],
  CUPOM_NAO_ENCONTRADO: [404, "Cupom não encontrado nesta conta."],
  ML_RECUSOU: [422, "O Mercado Livre recusou a operação."],
  ML_CUPOM_EXCLUSIVO_RECUSADO: [422, "O Mercado Livre não permite alterar este cupom pela API; use o Seller Center."],
  SHOPEE_RECUSOU: [422, "A Shopee recusou a operação."],
  MARKETPLACE_INDISPONIVEL: [502, "O marketplace não respondeu como esperado. Tente de novo em instantes."],
  // Onda 3 — escritas (ADENDO 3)
  ESCRITA_DESABILITADA: [403, "Edição de cupons ainda não liberada neste ambiente."],
  ACAO_INVALIDA: [400, "Ação inválida."],
  ACAO_NAO_PERMITIDA: [409, "Esta ação não é permitida para este cupom."],
  ENTRADA_INVALIDA: [400, "Valores inválidos para o cupom."],
  OPERACAO_NAO_ENCONTRADA: [404, "Operação não encontrada. Prepare de novo."],
  OPERACAO_EXPIRADA: [409, "A confirmação expirou. Prepare de novo."],
  OPERACAO_DIVERGENTE: [409, "O cupom mudou desde a preparação. Revise e prepare de novo."],
  OPERACAO_EM_ANDAMENTO: [409, "Já existe uma operação em andamento para esta conta. Aguarde."],
  OPERACAO_JA_FINALIZADA: [409, "Esta operação já foi finalizada."],
  CONFIRMACAO_REFORCADA_OBRIGATORIA: [400, "Confirme que entende o impacto em compradores reais."],
  CUPOM_JA_EXISTE: [409, "Já existe um cupom com este nome/código nesta conta. Confira a lista."],
  ESCRITA_INCERTA: [504, "Sem confirmação do marketplace: o cupom pode ter sido alterado/criado. Confira a lista antes de tentar de novo."],
  SCHEMA_INDISPONIVEL: [503, "Registro de operações indisponível no momento. Tente de novo em instantes."],
});

class CuponsError extends Error {
  constructor(code, { message, status, dica, faltando, campo } = {}) {
    const padrao = ERROS[code] || [500, "Erro interno."];
    super(message || padrao[1]);
    this.name = "CuponsError";
    this.code = code;
    this.status = status || padrao[0];
    if (dica) this.dica = String(dica);
    if (Array.isArray(faltando) && faltando.length) this.faltando = faltando.map(String);
    if (campo) this.campo = String(campo);
  }

  // Só o que pode ir ao front: nunca stack, corpo cru do marketplace ou token.
  toJSON() {
    const out = { ok: false, code: this.code, erro: this.message };
    if (this.dica) out.dica = this.dica;
    if (this.faltando) out.faltando = this.faltando;
    if (this.campo) out.campo = this.campo;
    return out;
  }
}

function erroCupons(code, extra) {
  return new CuponsError(code, extra);
}

function numeroOuNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function textoOuNull(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
}

function dataOuNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const d = typeof v === "number" ? new Date(v) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// Bruto → { audiencia, audiencia_bruta }. Ausente → null/null; não mapeado →
// "desconhecida" + bruto sanitizado ([a-z0-9_], até 40), nunca descartado.
function normalizarAudiencia(bruto) {
  if (bruto === null || bruto === undefined || String(bruto).trim() === "") {
    return { audiencia: null, audiencia_bruta: null };
  }
  const limpo = String(bruto).trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/[^a-z0-9_]/g, "").slice(0, 40);
  if (!limpo) return { audiencia: "desconhecida", audiencia_bruta: null };
  return { audiencia: MAPA_AUDIENCIA[limpo] || "desconhecida", audiencia_bruta: limpo };
}

// ADENDO 2b (21/12): a listagem pública do ML traz os cupons exclusivos com o
// mesmo type e SEM campo de audiência; o único rótulo é o NOME (editável pelo
// vendedor). Classificar pelo nome é HEURÍSTICA: só pista, origem "nome", e
// nunca torna o cupom gerenciável (não há padrão que devolva "todos").
const PADROES_AUDIENCIA_NOME = Object.freeze([
  [/carrinhos?\s+abandonados?/, "carrinho_abandonado"],
  [/novos?\s+seguidor/, "novos_seguidores"],
  [/seguidor/, "seguidores"],
  [/recompra|comprar\s+de\s+novo|compre\s+de\s+novo|clientes?\s+recorrentes?/, "recompra"],
  [/\blive\b|ao\s+vivo/, "live"],
  [/\bvideos?\b|\bclips?\b/, "video"],
  [/afiliad/, "afiliados"],
]);

function audienciaPorNome(nome) {
  if (nome === null || nome === undefined) return null;
  const n = String(nome).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  for (const [re, aud] of PADROES_AUDIENCIA_NOME) if (re.test(n)) return aud;
  return null;
}

// Ordem: campo do marketplace (se vier) → nome (heurística) → "desconhecida".
function resolverAudiencia({ bruto, nome } = {}) {
  const pelo = normalizarAudiencia(bruto);
  if (pelo.audiencia !== null) return { ...pelo, audiencia_origem: "campo" };
  const porNome = audienciaPorNome(nome);
  if (porNome) return { audiencia: porNome, audiencia_bruta: null, audiencia_origem: "nome" };
  return { audiencia: "desconhecida", audiencia_bruta: null, audiencia_origem: null };
}

// ADENDO 4 (22/12) + ADENDO 5 (22/12): audiências CONHECIDAS e diferentes de
// "todos". No ML estas audiências (ou exclusivo_minha_pagina === true) marcam
// `exclusivo: true` e exigem confirmação reforçada no preparar/executar; não
// impedem mais a escrita. "desconhecida"/null = sem informação (exclusivo false
// na regra do ML, exclusivo_minha_pagina null no modelo genérico).
const AUDIENCIAS_EXCLUSIVAS = AUDIENCIAS.filter((a) => a !== "todos" && a !== "desconhecida");

function boolOuNull(v) {
  return v === true || v === false ? v : null;
}

// Modelo genérico (fail-closed, usado por montarCupom/Shopee): escrita só para
// cupom comum (audiência "todos") que não foi criado pela plataforma. No ML a
// regra de escrita é aplicarRegraEscritaMl (§A).
function somenteLeituraPor({ audiencia = null, criadoPelaPlataforma = false } = {}) {
  if (criadoPelaPlataforma) return "plataforma";
  if (audiencia !== "todos") return "audiencia";
  return null;
}

function acoesPara(statusExibicao, { criadoPelaPlataforma = false, audiencia = "todos" } = {}) {
  if (somenteLeituraPor({ audiencia, criadoPelaPlataforma })) return [];
  return [...(ACOES_POR_STATUS[statusExibicao] || [])];
}

// ADENDO 3 — flag de segurança das escritas. Lida a CADA chamada (não cachear).
// Só a string exata "true" liga; qualquer outro valor/ausência = desligada.
function escritaHabilitada(env = process.env) {
  return Boolean(env) && env.CUPONS_ESCRITA_HABILITADA === "true";
}

// ADENDO 5 §A (substitui ADENDO 3 c e o bloqueio por audiência):
// - criado_pela_plataforma === true → somente leitura, motivo plataforma, sem ações.
// - Senão, QUALQUER audiência (inclusive exclusiva/desconhecida/null) e qualquer
//   origem → gerenciável: ações do status_exibicao (agendado: editar/excluir;
//   ativo: editar/encerrar; demais: []).
// - `criado_pela_venforce` fica só informativo; `exclusivo` e `confirmacao_reforcada`
//   (boolean) indicam cupom exclusivo (audiência exclusiva ou capability).
// Outros marketplaces: devolve o cupom como veio. Nunca muta a entrada.
function ehCupomExclusivo(cupom) {
  if (!cupom || typeof cupom !== "object") return false;
  return AUDIENCIAS_EXCLUSIVAS.includes(cupom.audiencia) || cupom.exclusivo_minha_pagina === true;
}

function aplicarRegraEscritaMl(cupom, { criadoPelaVenforce = false } = {}) {
  if (!cupom || cupom.marketplace !== "meli") return cupom;
  const exclusivo = ehCupomExclusivo(cupom);
  const out = {
    ...cupom,
    criado_pela_venforce: criadoPelaVenforce === true,
    exclusivo,
    confirmacao_reforcada: exclusivo,
  };
  if (cupom.criado_pela_plataforma === true) {
    return { ...out, somente_leitura: true, motivo_somente_leitura: MOTIVO_SOMENTE_LEITURA.plataforma, acoes: [] };
  }
  return { ...out, somente_leitura: false, motivo_somente_leitura: null, acoes: [...(ACOES_POR_STATUS[cupom.status_exibicao] || [])] };
}

function umDe(v, lista, padrao) {
  return lista.includes(v) ? v : padrao;
}

// Monta o cupom do contrato. `c` vem do serviço do marketplace já traduzido
// para os nomes do modelo; nada fora da whitelist passa.
function montarCupom(c = {}) {
  const marketplace = umDe(c.marketplace, MARKETPLACES, null);
  if (!marketplace) throw new TypeError("montarCupom: marketplace inválido");
  const id = textoOuNull(c.id);
  if (!id) throw new TypeError("montarCupom: id obrigatório");
  const status = umDe(c.status_exibicao, STATUS_EXIBICAO, "desconhecido");
  const criadoPelaPlataforma = c.criado_pela_plataforma === true;
  const audiencia = umDe(c.audiencia, AUDIENCIAS, c.audiencia == null ? null : "desconhecida");
  const audienciaBruta = textoOuNull(c.audiencia_bruta);
  const exclusivo = typeof c.exclusivo_minha_pagina === "boolean"
    ? c.exclusivo_minha_pagina
    : audiencia === "todos" ? false
      : AUDIENCIAS_EXCLUSIVAS.includes(audiencia) ? true : null;
  const motivo = somenteLeituraPor({ audiencia, criadoPelaPlataforma });
  const orcamento = numeroOuNull(c.orcamento);
  const saldo = numeroOuNull(c.saldo);
  // ADENDO 5 §A: desconto concedido = orçamento - saldo (fato visto), só quando
  // ambos são números finitos e o resultado é >= 0; ausente/inconsistente é null.
  const descontoConcedido = orcamento !== null && saldo !== null && orcamento - saldo >= 0
    ? Math.round((orcamento - saldo) * 100) / 100
    : null;
  return {
    marketplace,
    id,
    nome: textoOuNull(c.nome),
    codigo: textoOuNull(c.codigo),
    publico: umDe(c.publico, ["com_codigo", "todos"], null),
    escopo: umDe(c.escopo, ["itens", "loja", "produtos"], null),
    tipo: umDe(c.tipo, ["valor", "percentual"], null),
    valor: numeroOuNull(c.valor),
    // ADENDO 2: nomes canônicos. Aceita os nomes antigos (teto/minimo) na entrada.
    desconto_maximo: numeroOuNull(c.desconto_maximo !== undefined ? c.desconto_maximo : c.teto),
    valor_minimo: numeroOuNull(c.valor_minimo !== undefined ? c.valor_minimo : c.minimo),
    orcamento,
    saldo,
    desconto_concedido: descontoConcedido,
    usos: numeroOuNull(c.usos),
    limite_usos: numeroOuNull(c.limite_usos),
    inicio: dataOuNull(c.inicio),
    fim: dataOuNull(c.fim),
    status_origem: textoOuNull(c.status_origem),
    status_exibicao: status,
    criado_pela_plataforma: criadoPelaPlataforma,
    audiencia,
    audiencia_origem: audiencia === null ? null : umDe(c.audiencia_origem, ["campo", "nome"], null),
    audiencia_bruta: audiencia === "desconhecida" ? (audienciaBruta && /^[a-z0-9_]{1,40}$/.test(audienciaBruta) ? audienciaBruta : null) : null,
    exclusivo_minha_pagina: exclusivo,
    aplicacao: umDe(c.aplicacao, ["codigo", "automatica"], null),
    renovacao_automatica: boolOuNull(c.renovacao_automatica),
    todos_anuncios: boolOuNull(c.todos_anuncios),
    somente_leitura: motivo !== null,
    motivo_somente_leitura: motivo ? MOTIVO_SOMENTE_LEITURA[motivo] : null,
    acoes: acoesPara(status, { criadoPelaPlataforma, audiencia }),
    itens_total: numeroOuNull(c.itens_total),
    detalhe_completo: c.detalhe_completo === true,
  };
}

// Resumo da lista: contagem por status_exibicao (agendado/ativo/encerrado/excluido).
function resumir(cupons = []) {
  const r = { total: 0, agendados: 0, ativos: 0, encerrados: 0, excluidos: 0 };
  for (const c of cupons) {
    r.total += 1;
    if (c.status_exibicao === "agendado") r.agendados += 1;
    else if (c.status_exibicao === "ativo") r.ativos += 1;
    else if (c.status_exibicao === "encerrado") r.encerrados += 1;
    else if (c.status_exibicao === "excluido") r.excluidos += 1;
  }
  return r;
}

module.exports = {
  MARKETPLACES,
  STATUS_EXIBICAO,
  ACOES,
  ACOES_POR_STATUS,
  AUDIENCIAS,
  AUDIENCIAS_EXCLUSIVAS,
  MAPA_AUDIENCIA,
  MOTIVO_SOMENTE_LEITURA,
  normalizarAudiencia,
  audienciaPorNome,
  resolverAudiencia,
  somenteLeituraPor,
  ehCupomExclusivo,
  boolOuNull,
  ERROS,
  CuponsError,
  erroCupons,
  acoesPara,
  escritaHabilitada,
  aplicarRegraEscritaMl,
  montarCupom,
  resumir,
  numeroOuNull,
  textoOuNull,
  dataOuNull,
};
