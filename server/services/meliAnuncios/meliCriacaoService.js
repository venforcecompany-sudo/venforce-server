// server/services/meliAnuncios/meliCriacaoService.js
// -----------------------------------------------------------------------------
// Módulo: Criação de Anúncios Mercado Livre
//
// Publica itens via API oficial (POST /items) reutilizando mlFetch + tokens
// já armazenados em ml_tokens. A descrição é enviada em etapa separada
// (POST /items/{id}/description), conforme documentação do ML.
// -----------------------------------------------------------------------------

const { mlFetch } = require("../../utils/mlClient");
const anunciosService = require("./meliAnunciosService");
const familia = require("./meliVariacoesFamilia");
const { tipoAnuncioPermitido, LIMITE_FRETE_GRATIS } = require("./meliCriacaoExtrasService");

const _dbModule = require("../../config/database");
const db =
  _dbModule && typeof _dbModule.query === "function"
    ? _dbModule
    : _dbModule.pool || _dbModule.default || _dbModule;

const SITE_ID = "MLB";
const TITLE_MAX = 60;
const PRECO_ATACADO_MAX_FAIXAS = 5;
const PRECO_ATACADO_CONTEXTOS = [
  "channel_marketplace",
  "user_type_business",
];
// Sale terms coletados na tela (Garantia e condições): só tipo e tempo de
// garantia vão ao anúncio. Os demais (descontos etc.) ficam fora do payload.
const SALE_TERMS_ENVIADOS = new Set(["WARRANTY_TYPE", "WARRANTY_TIME"]);

// -----------------------------------------------------------------------------
// Schema de auditoria das publicações criadas pelo VenForce
// -----------------------------------------------------------------------------
let _schemaPronto = false;

async function ensureSchema() {
  if (_schemaPronto) return;

  await db.query(`
    CREATE TABLE IF NOT EXISTS meli_anuncio_publicacoes (
      id              SERIAL PRIMARY KEY,
      cliente_id      INTEGER NOT NULL,
      cliente_slug    TEXT NOT NULL,
      ml_user_id      TEXT,
      item_id         TEXT,
      permalink       TEXT,
      status          TEXT,
      titulo          TEXT,
      category_id     TEXT,
      payload_json    JSONB,
      resposta_json   JSONB,
      erro_json       JSONB,
      created_by      INTEGER,
      created_at      TIMESTAMPTZ DEFAULT NOW(),
      updated_at      TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await db.query(
    `CREATE INDEX IF NOT EXISTS idx_meli_pub_cliente
       ON meli_anuncio_publicacoes (cliente_id);`
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS idx_meli_pub_item
       ON meli_anuncio_publicacoes (item_id);`
  );
  await db.query(`
    ALTER TABLE meli_anuncio_publicacoes
      ADD COLUMN IF NOT EXISTS preco_atacado_status TEXT,
      ADD COLUMN IF NOT EXISTS preco_atacado_config_json JSONB,
      ADD COLUMN IF NOT EXISTS preco_atacado_erro_json JSONB,
      ADD COLUMN IF NOT EXISTS cliente_conta_id INTEGER;
  `);

  _schemaPronto = true;
}

// -----------------------------------------------------------------------------
// Mapeamento amigável de erros da API ML
// -----------------------------------------------------------------------------
const ERROS_CONHECIDOS = {
  "item.category_id.invalid": {
    campo: "category_id",
    mensagem: "A categoria informada é inválida ou não aceita publicação.",
    sugestao: "Busque novamente a categoria e selecione uma opção válida na lista.",
  },
  "item.attributes.missing_required": {
    campo: "attributes",
    mensagem: "Faltam atributos obrigatórios da categoria.",
    sugestao: "Preencha todos os atributos marcados como obrigatórios.",
  },
  "item.attribute.invalid": {
    campo: "attributes",
    mensagem: "Um ou mais atributos possuem valor inválido.",
    sugestao: "Confira os valores permitidos de cada atributo da categoria.",
  },
  "item.pictures.invalid": {
    campo: "pictures",
    mensagem: "As imagens enviadas são inválidas ou inacessíveis.",
    sugestao: "Use URLs públicas HTTPS de imagens JPG, PNG ou WEBP.",
  },
  "item.price.invalid": {
    campo: "price",
    mensagem: "O preço informado é inválido.",
    sugestao: "Informe um preço maior que zero, no formato numérico.",
  },
  "item.title.invalid": {
    campo: "title",
    mensagem: "O título do anúncio é inválido.",
    sugestao: "Use até 60 caracteres, sem caracteres especiais proibidos.",
  },
  "body.invalid_fields": {
    campo: null,
    mensagem: "Um ou mais campos do anúncio estão inválidos.",
    sugestao: "Revise os campos destacados e tente publicar novamente.",
  },
  "seller.unable_to_list": {
    campo: null,
    mensagem: "Esta conta não tem permissão para publicar anúncios.",
    sugestao: "Verifique o status da conta no Mercado Livre e as permissões do aplicativo.",
  },
  "forbidden": {
    campo: null,
    mensagem: "Acesso negado pela API do Mercado Livre.",
    sugestao: "Reconecte a conta ML do cliente e confirme o escopo de escrita.",
  },
  "unauthorized": {
    campo: null,
    mensagem: "Token do Mercado Livre inválido ou expirado.",
    sugestao: "Reconecte a conta ML em Clientes → Conectar ML.",
  },
};

function mapearErroMl(data, status) {
  const causes = Array.isArray(data && data.cause) ? data.cause : [];
  const erros = [];

  for (const cause of causes) {
    const code = String((cause && (cause.code || cause.error)) || "").trim();
    const known = ERROS_CONHECIDOS[code];
    erros.push({
      codigo: code || "ml_api_error",
      campo: known ? known.campo : inferirCampo(cause),
      mensagem:
        (known && known.mensagem) ||
        (cause && cause.message) ||
        "Erro retornado pela API do Mercado Livre.",
      sugestao:
        (known && known.sugestao) ||
        "Revise os dados do anúncio e tente novamente.",
      detalhe: cause && cause.message ? String(cause.message) : null,
    });
  }

  if (!erros.length) {
    const code = String((data && (data.error || data.code)) || "").trim();
    const known = ERROS_CONHECIDOS[code];
    erros.push({
      codigo: code || `http_${status || 400}`,
      campo: known ? known.campo : null,
      mensagem:
        (known && known.mensagem) ||
        (data && data.message) ||
        "Falha ao publicar o anúncio no Mercado Livre.",
      sugestao:
        (known && known.sugestao) ||
        "Revise os dados e tente novamente. Se persistir, reconecte a conta ML.",
      detalhe: data && data.message ? String(data.message) : null,
    });
  }

  return {
    ok: false,
    codigo: "ML_API_ERROR",
    motivo: erros[0].mensagem,
    erros,
    statusMl: status || null,
    respostaMl: data || null,
  };
}

function inferirCampo(cause) {
  const msg = String((cause && cause.message) || "").toLowerCase();
  if (msg.includes("category")) return "category_id";
  if (msg.includes("title")) return "title";
  if (msg.includes("price")) return "price";
  if (msg.includes("picture") || msg.includes("image")) return "pictures";
  if (msg.includes("quantity") || msg.includes("stock")) return "available_quantity";
  if (msg.includes("attribute")) return "attributes";
  if (msg.includes("condition")) return "condition";
  return null;
}

// -----------------------------------------------------------------------------
// Validações locais (antes de chamar a API)
// -----------------------------------------------------------------------------
// Nome genérico do produto no modelo novo do ML (User Products). Sem um
// family_name explícito, o título digitado serve de nome da família.
function nomeDaFamilia(d) {
  return String((d && (d.family_name || d.title)) || "").trim();
}

// opcoes.modeloUserProducts: a conta tem a tag "user_product_seller". Nesse
// modelo o ML exige family_name, gera o título sozinho (title NÃO pode ir no
// POST) e não aceita o array variations: cada variação vira um anúncio. Ver
// documentacao_api_meli/preco-variacao.md ("Publicar um item").
function validarDadosPublicacao(dados, opcoes = {}) {
  const erros = [];
  const d = dados || {};
  const modeloUP = !!(opcoes && opcoes.modeloUserProducts);

  // Conta de marca: o ML recusa sem a loja oficial.
  if (opcoes && opcoes.lojaOficialObrigatoria && !String(d.official_store_id == null ? "" : d.official_store_id).trim()) {
    erros.push({
      campo: "official_store_id",
      mensagem: "Escolha a loja oficial do anúncio.",
      sugestao: "Esta conta é de marca: o Mercado Livre exige dizer em qual loja oficial o anúncio entra.",
    });
  }

  const title = String(d.title || "").trim();
  if (modeloUP) {
    if (!nomeDaFamilia(d)) {
      erros.push({
        campo: "family_name",
        mensagem: "Nome do produto é obrigatório.",
        sugestao: "Informe um nome genérico do produto (ex.: Fone JBL Tune 520BT). O Mercado Livre monta o título a partir dele.",
      });
    }
  } else if (!title) {
    erros.push({
      campo: "title",
      mensagem: "Título é obrigatório.",
      sugestao: "Informe um título descritivo do produto.",
    });
  } else if (title.length > TITLE_MAX) {
    erros.push({
      campo: "title",
      mensagem: `Título excede o limite recomendado de ${TITLE_MAX} caracteres.`,
      sugestao: `Reduza o título para no máximo ${TITLE_MAX} caracteres.`,
    });
  }

  if (!String(d.category_id || "").trim()) {
    erros.push({
      campo: "category_id",
      mensagem: "Categoria é obrigatória.",
      sugestao: "Busque e selecione uma categoria do Mercado Livre.",
    });
  }

  const price = Number(d.price);
  if (!Number.isFinite(price) || price <= 0) {
    erros.push({
      campo: "price",
      mensagem: "Preço deve ser maior que zero.",
      sugestao: "Informe um valor numérico positivo.",
    });
  }

  // Com variações, o estoque é de cada variação (a vazia usa o principal).
  const variacoes = familia.variacoesDe(d);
  erros.push(...familia.validarVariacoes(d));
  const qty = Number(d.available_quantity);
  const estoqueNasVariacoes = variacoes.length > 0 && variacoes.every((v) => {
    const q = Number(v.available_quantity);
    return v.available_quantity != null && v.available_quantity !== "" && Number.isInteger(q) && q > 0;
  });
  if (!estoqueNasVariacoes && (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty))) {
    erros.push({
      campo: "available_quantity",
      mensagem: "Estoque deve ser um número inteiro positivo.",
      sugestao: "Informe a quantidade disponível (mínimo 1).",
    });
  }

  if (!String(d.condition || "").trim()) {
    erros.push({
      campo: "condition",
      mensagem: "Condição do produto é obrigatória.",
      sugestao: "Selecione novo, usado ou recondicionado.",
    });
  }

  if (!String(d.currency_id || "").trim()) {
    erros.push({
      campo: "currency_id",
      mensagem: "Moeda é obrigatória.",
      sugestao: "Use BRL para o site MLB.",
    });
  }

  if (!String(d.buying_mode || "").trim()) {
    erros.push({
      campo: "buying_mode",
      mensagem: "Modo de compra é obrigatório.",
      sugestao: "Use buy_it_now (compra imediata).",
    });
  }

  if (!String(d.listing_type_id || "").trim()) {
    erros.push({
      campo: "listing_type_id",
      mensagem: "Tipo de anúncio é obrigatório.",
      sugestao: "Escolha Clássico ou Premium.",
    });
  } else if (!tipoAnuncioPermitido(d.listing_type_id)) {
    erros.push({
      campo: "listing_type_id",
      mensagem: "Tipo de anúncio inválido.",
      sugestao: "Escolha Clássico ou Premium.",
    });
  }

  // Foto do rascunho: { id } (upload ao ML) ou { source } (legado/clone).
  const pictures = Array.isArray(d.pictures) ? d.pictures : [];
  const fotoValida = (pic) => {
    const id = String((pic && pic.id) || "").trim();
    if (id) return true;
    const src = String((pic && pic.source) || "").trim();
    return !!src && /^https?:\/\//i.test(src);
  };
  if (!pictures.length) {
    erros.push({
      campo: "pictures",
      mensagem: "Envie ao menos uma foto.",
      sugestao: "Arraste ou escolha as fotos do produto na seção Fotos.",
    });
  } else {
    pictures.forEach((pic, idx) => {
      if (!fotoValida(pic)) {
        erros.push({
          campo: "pictures",
          mensagem: `Foto #${idx + 1} inválida.`,
          sugestao: "Use uma foto enviada pela tela ou uma URL pública iniciando com http:// ou https://.",
        });
      }
    });
  }

  const requiredAttrs = Array.isArray(d.requiredAttributeIds)
    ? d.requiredAttributeIds
    : [];
  const attributes = Array.isArray(d.attributes) ? d.attributes : [];
  const filled = new Set(
    attributes
      .filter((a) => {
        if (!a || !a.id) return false;
        const hasValueId = a.value_id != null && String(a.value_id).trim() !== "";
        const hasValueName =
          a.value_name != null && String(a.value_name).trim() !== "";
        return hasValueId || hasValueName;
      })
      .map((a) => String(a.id))
  );

  // Atributo de variação (cor, tamanho…) vem de cada variação.
  for (const v of variacoes) {
    for (const c of Array.isArray(v.attribute_combinations) ? v.attribute_combinations : []) {
      if (c && c.id) filled.add(String(c.id));
    }
  }
  for (const attrId of requiredAttrs) {
    if (!filled.has(String(attrId))) {
      erros.push({
        campo: "attributes",
        mensagem: `Atributo obrigatório ausente: ${attrId}.`,
        sugestao: "Preencha todos os atributos obrigatórios da categoria.",
      });
    }
  }

  erros.push(...validarPrecoAtacado(d.precoAtacado, price));

  return erros;
}

function normalizarFaixasPrecoAtacado(precoAtacado) {
  if (!precoAtacado || !precoAtacado.habilitado) return [];
  return (Array.isArray(precoAtacado.faixas) ? precoAtacado.faixas : [])
    .map((faixa) => ({
      quantidadeMinima: Number(faixa && faixa.quantidadeMinima),
      precoUnitario: Number(faixa && faixa.precoUnitario),
    }))
    .sort((a, b) => a.quantidadeMinima - b.quantidadeMinima);
}

function validarPrecoAtacado(precoAtacado, precoNormal) {
  if (!precoAtacado || !precoAtacado.habilitado) return [];

  const erros = [];
  const faixasOriginais = Array.isArray(precoAtacado.faixas)
    ? precoAtacado.faixas
    : [];

  if (!faixasOriginais.length) {
    erros.push({
      campo: "precoAtacado.faixas",
      mensagem: "Adicione ao menos uma faixa de preço de atacado.",
      sugestao: "Informe a quantidade mínima e o preço por unidade.",
    });
    return erros;
  }

  if (faixasOriginais.length > PRECO_ATACADO_MAX_FAIXAS) {
    erros.push({
      campo: "precoAtacado.faixas",
      mensagem: `É permitido cadastrar no máximo ${PRECO_ATACADO_MAX_FAIXAS} faixas de preço de atacado.`,
      sugestao: "Remova as faixas excedentes.",
    });
  }

  const faixas = normalizarFaixasPrecoAtacado(precoAtacado);
  const quantidades = new Set();
  const precoBase = Number(precoNormal);

  faixas.forEach((faixa, index) => {
    if (
      !Number.isInteger(faixa.quantidadeMinima) ||
      faixa.quantidadeMinima <= 1
    ) {
      erros.push({
        campo: `precoAtacado.faixas.${index}.quantidadeMinima`,
        mensagem: "A quantidade mínima deve ser um número inteiro maior que 1.",
        sugestao: "Informe 2 ou mais unidades.",
      });
    } else if (quantidades.has(faixa.quantidadeMinima)) {
      erros.push({
        campo: `precoAtacado.faixas.${index}.quantidadeMinima`,
        mensagem: `A quantidade mínima ${faixa.quantidadeMinima} está repetida.`,
        sugestao: "Use uma quantidade mínima diferente em cada faixa.",
      });
    }
    quantidades.add(faixa.quantidadeMinima);

    if (!Number.isFinite(faixa.precoUnitario) || faixa.precoUnitario <= 0) {
      erros.push({
        campo: `precoAtacado.faixas.${index}.precoUnitario`,
        mensagem: "O preço por unidade deve ser maior que zero.",
        sugestao: "Informe um valor numérico positivo.",
      });
    } else if (
      Number.isFinite(precoBase) &&
      faixa.precoUnitario >= precoBase
    ) {
      erros.push({
        campo: `precoAtacado.faixas.${index}.precoUnitario`,
        mensagem: "O preço de atacado deve ser menor que o preço normal.",
        sugestao: "Reduza o preço por unidade desta faixa.",
      });
    }

    if (
      index > 0 &&
      Number.isFinite(faixa.precoUnitario) &&
      Number.isFinite(faixas[index - 1].precoUnitario) &&
      faixa.precoUnitario >= faixas[index - 1].precoUnitario
    ) {
      erros.push({
        campo: `precoAtacado.faixas.${index}.precoUnitario`,
        mensagem:
          "O preço por unidade deve diminuir conforme a quantidade aumenta.",
        sugestao: "Use preços estritamente decrescentes entre as faixas.",
      });
    }
  });

  return erros;
}

// -----------------------------------------------------------------------------
// Montagem do payload ML (genérico por categoria)
// -----------------------------------------------------------------------------
function montarAtributo(attr) {
  if (!attr || !attr.id) return null;
  const valores = [];
  for (const v of Array.isArray(attr.values) ? attr.values : []) {
    if (!v || typeof v !== "object") continue;
    const item = {};
    if (v.id != null && String(v.id).trim() !== "") item.id = String(v.id).trim();
    if (v.name != null && String(v.name).trim() !== "") item.name = String(v.name).trim();
    if (item.id == null && item.name == null) continue;
    valores.push(item);
  }
  if (valores.length >= 2) {
    return { id: String(attr.id), values: valores };
  }
  const out = { id: String(attr.id) };
  if (attr.value_id != null && String(attr.value_id).trim() !== "") {
    out.value_id = String(attr.value_id);
  }
  if (attr.value_name != null && String(attr.value_name).trim() !== "") {
    out.value_name = String(attr.value_name).trim();
  }
  if (out.value_id == null && out.value_name == null) return null;
  return out;
}

function montarSaleTerm(term) {
  if (!term || !term.id) return null;
  const out = { id: String(term.id) };
  if (term.value_id != null && String(term.value_id).trim() !== "") {
    out.value_id = String(term.value_id);
  }
  if (term.value_name != null && String(term.value_name).trim() !== "") {
    out.value_name = String(term.value_name).trim();
  }
  if (out.value_id == null && out.value_name == null) return null;
  return out;
}

function montarVariacao(v) {
  if (!v || typeof v !== "object") return null;
  const out = {};

  if (v.price != null) out.price = Number(v.price);
  if (v.available_quantity != null) {
    out.available_quantity = Number(v.available_quantity);
  }
  if (Array.isArray(v.attribute_combinations)) {
    out.attribute_combinations = v.attribute_combinations
      .map(montarAtributo)
      .filter(Boolean);
  }
  if (Array.isArray(v.picture_ids)) {
    out.picture_ids = v.picture_ids.map(String);
  }
  if (Array.isArray(v.attributes)) {
    out.attributes = v.attributes.map(montarAtributo).filter(Boolean);
  }
  if (v.seller_custom_field) {
    out.seller_custom_field = String(v.seller_custom_field);
  }

  return Object.keys(out).length ? out : null;
}

function montarPayloadItem(dados, opcoes = {}) {
  const d = dados || {};
  const modeloUP = !!(opcoes && opcoes.modeloUserProducts);
  const payload = {
    title: String(d.title || "").trim(),
    category_id: String(d.category_id || "").trim(),
    price: Number(d.price),
    currency_id: String(d.currency_id || "BRL").trim(),
    available_quantity: Number(d.available_quantity),
    buying_mode: String(d.buying_mode || "buy_it_now").trim(),
    condition: String(d.condition || "new").trim(),
    listing_type_id: String(d.listing_type_id || "").trim(),
    pictures: (Array.isArray(d.pictures) ? d.pictures : [])
      .map((p) => {
        const id = String((p && p.id) || "").trim();
        if (id) return { id };
        const source = String((p && p.source) || "").trim();
        return source ? { source } : null;
      })
      .filter(Boolean),
  };

  const attributes = (Array.isArray(d.attributes) ? d.attributes : [])
    .map(montarAtributo)
    .filter(Boolean);
  if (attributes.length) payload.attributes = attributes;

  const saleTerms = (Array.isArray(d.sale_terms) ? d.sale_terms : [])
    .filter((t) => t && SALE_TERMS_ENVIADOS.has(String(t.id)))
    .map(montarSaleTerm)
    .filter(Boolean);
  if (saleTerms.length) payload.sale_terms = saleTerms;

  const variations = (Array.isArray(d.variations) ? d.variations : [])
    .map(montarVariacao)
    .filter(Boolean);
  if (variations.length) {
    payload.variations = variations;
    // Com variações, o estoque/preço ficam nas variações (API ML).
    delete payload.available_quantity;
    if (variations.some((v) => v.price != null)) {
      delete payload.price;
    }
  }

  if (d.seller_custom_field) {
    payload.seller_custom_field = String(d.seller_custom_field).trim();
  }

  // Sem frete informado o ML assume ME1 e recusa conta que não tem
  // ("User has not mode me1"): o padrão é Mercado Envios (me2).
  payload.shipping = d.shipping && typeof d.shipping === "object" && d.shipping.mode
    ? { ...d.shipping }
    : { mode: "me2", ...(d.shipping && typeof d.shipping === "object" ? d.shipping : {}) };
  // Quem paga o frete: "gratis" (o vendedor oferece) ou "comprador". A partir
  // de R$ 79 o ML obriga o frete grátis, então vai true de qualquer jeito.
  if (d.frete === "gratis" || d.frete === "comprador") {
    const precos = [Number(d.price), ...variations.map((v) => Number(v.price))].filter((p) => Number.isFinite(p));
    const maior = precos.length ? Math.max(...precos) : 0;
    payload.shipping.free_shipping = d.frete === "gratis" || maior >= LIMITE_FRETE_GRATIS;
  }

  // Conta de marca (loja oficial) precisa dizer em qual loja o anúncio entra.
  if (d.official_store_id != null && String(d.official_store_id).trim() !== "") {
    payload.official_store_id = Number(d.official_store_id) || String(d.official_store_id).trim();
  }

  if (modeloUP) {
    // Modelo User Products: family_name no lugar do title e sem variations
    // (a validação já recusa variações nesse modelo).
    payload.family_name = nomeDaFamilia(d);
    delete payload.title;
    delete payload.variations;
  }

  return payload;
}

// -----------------------------------------------------------------------------
// Status da conta / helpers de consulta
// -----------------------------------------------------------------------------
async function obterStatusConta(clienteId, clienteContaId = null) {
  let contexto;
  try {
    contexto = await anunciosService.resolverContextoConta({ clienteId, clienteContaId, requireUsableGrant: true });
  } catch (err) {
    if (err.statusCode) throw err; // 409 MULTIPLE_MARKETPLACE_ACCOUNTS propaga intacto
    contexto = null;
  }
  const mlUserId = contexto?.mlUserId || null;
  if (!mlUserId) {
    return {
      ok: false,
      codigo: "NO_TOKEN",
      motivo:
        "Cliente sem token Mercado Livre. Conecte a conta em Clientes → Conectar ML.",
      mlConectado: false,
      tokenValido: false,
      podePublicar: false,
      precoAtacadoElegivel: false,
    };
  }
  const contaId = contexto?.contaId ?? null;

  let me = null;
  try {
    const resp = await mlFetch(
      clienteId,
      `/users/${encodeURIComponent(mlUserId)}`,
      { mlUserId }
    );
    if (!resp.ok) {
      return {
        ok: false,
        codigo: "TOKEN_INVALIDO",
        motivo: "Não foi possível validar o token do Mercado Livre.",
        mlConectado: true,
        tokenValido: false,
        podePublicar: false,
        precoAtacadoElegivel: false,
        mlUserId: String(mlUserId),
        contaId,
        statusMl: resp.status,
      };
    }
    me = resp.data;
  } catch (err) {
    return {
      ok: false,
      codigo: "TOKEN_INVALIDO",
      motivo: err.message || "Falha ao validar token ML.",
      mlConectado: true,
      tokenValido: false,
      podePublicar: false,
      precoAtacadoElegivel: false,
      mlUserId: String(mlUserId),
      contaId,
    };
  }

  const siteStatus = String(
    (me && me.status && me.status.site_status) || ""
  ).toLowerCase();
  const listAllow =
    me && me.status && me.status.list && typeof me.status.list.allow === "boolean"
      ? me.status.list.allow
      : true;
  // Conta apta quando site_status está ativo (ou ausente) e list.allow !== false.
  const podePublicar =
    (siteStatus === "active" || siteStatus === "") && listAllow !== false;
  const tags = Array.isArray(me && me.tags) ? me.tags.map(String) : [];

  // Conta de marca: todo anúncio precisa de official_store_id ("Users type
  // brand have to provide a official store id"). As lojas vêm de
  // /users/{id}/brands; o status da loja não é filtro (a Rikam publica numa
  // loja "deactivated").
  const contaMarca = tags.includes("brand") || String(me.user_type || "") === "brand";
  let lojasOficiais = [];
  if (contaMarca) {
    try {
      const rb = await mlFetch(clienteId, `/users/${encodeURIComponent(me.id || mlUserId)}/brands`, { mlUserId });
      const marcas = rb && rb.ok && rb.data && Array.isArray(rb.data.brands) ? rb.data.brands : [];
      lojasOficiais = marcas
        .filter((b) => b && b.official_store_id != null)
        .map((b) => ({ id: Number(b.official_store_id), nome: b.fantasy_name || b.name || String(b.official_store_id), status: b.status || null }));
    } catch (_) {
      lojasOficiais = [];
    }
  }

  return {
    ok: true,
    mlConectado: true,
    tokenValido: true,
    podePublicar,
    mlUserId: String(me.id || mlUserId),
    contaId,
    nickname: me.nickname || null,
    email: me.email || null,
    siteId: me.site_id || SITE_ID,
    statusConta: (me.status && me.status.site_status) || "unknown",
    listAllow,
    permalink: me.permalink || null,
    precoAtacadoElegivel: tags.includes("business"),
    modeloUserProducts: tags.includes("user_product_seller"),
    contaMarca,
    lojasOficiais,
  };
}

// Conta de marca com uma loja só: a loja vai sozinha. Com várias, quem escolhe
// é a operação (validarDadosPublicacao aponta a falta).
function completarLojaOficial(dados, statusConta) {
  const d = dados || {};
  const lojas = (statusConta && statusConta.lojasOficiais) || [];
  if (statusConta && statusConta.contaMarca && !String(d.official_store_id == null ? "" : d.official_store_id).trim() && lojas.length === 1) {
    return { ...d, official_store_id: lojas[0].id };
  }
  return d;
}

async function buscarCategorias(clienteId, q, mlUserId = null) {
  const termo = String(q || "").trim();
  if (!termo || termo.length < 2) {
    return { ok: false, motivo: "Informe ao menos 2 caracteres para buscar categorias." };
  }

  // domain_discovery sugere categorias a partir do título/termo do produto
  const path =
    `/sites/${SITE_ID}/domain_discovery/search?q=` +
    encodeURIComponent(termo) +
    `&limit=8`;

  const resp = await mlFetch(clienteId, path, { mlUserId });
  if (!resp.ok) {
    return mapearErroMl(resp.data, resp.status);
  }

  const rows = Array.isArray(resp.data) ? resp.data : [];
  const categorias = rows.map((r) => ({
    category_id: r.category_id,
    category_name: r.category_name,
    domain_id: r.domain_id,
    domain_name: r.domain_name,
  }));

  return { ok: true, categorias };
}

async function obterAtributosCategoria(clienteId, categoryId, mlUserId = null) {
  const id = String(categoryId || "").trim();
  if (!id) {
    return { ok: false, motivo: "Informe categoryId." };
  }

  const resp = await mlFetch(
    clienteId,
    `/categories/${encodeURIComponent(id)}/attributes`,
    { mlUserId }
  );
  if (!resp.ok) {
    return mapearErroMl(resp.data, resp.status);
  }

  const attrs = Array.isArray(resp.data) ? resp.data : [];
  const atributos = attrs.map((a) => ({
    id: a.id,
    name: a.name,
    value_type: a.value_type,
    value_max_length: a.value_max_length || null,
    tags: a.tags || {},
    required: !!(a.tags && (a.tags.required || a.tags.catalog_required)),
    variationAttribute: !!(a.tags && a.tags.allow_variations),
    values: Array.isArray(a.values)
      ? a.values.map((v) => ({ id: v.id, name: v.name }))
      : [],
    allowed_units: Array.isArray(a.allowed_units) ? a.allowed_units : [],
    default_unit: a.default_unit || null,
  }));

  return {
    ok: true,
    category_id: id,
    atributos,
    obrigatorios: atributos.filter((a) => a.required).map((a) => a.id),
  };
}

async function obterSaleTermsCategoria(clienteId, categoryId, mlUserId = null) {
  const id = String(categoryId || "").trim();
  if (!id) {
    return { ok: false, motivo: "Informe categoryId." };
  }

  const resp = await mlFetch(
    clienteId,
    `/categories/${encodeURIComponent(id)}/sale_terms`,
    { mlUserId }
  );
  if (!resp.ok) {
    // Algumas categorias podem não expor sale_terms — não bloqueia o fluxo.
    return { ok: true, category_id: id, saleTerms: [] };
  }

  const terms = Array.isArray(resp.data) ? resp.data : [];
  return {
    ok: true,
    category_id: id,
    saleTerms: terms.map((t) => ({
      id: t.id,
      name: t.name,
      value_type: t.value_type,
      tags: t.tags || {},
      required: !!(t.tags && t.tags.required),
      values: Array.isArray(t.values)
        ? t.values.map((v) => ({ id: v.id, name: v.name }))
        : [],
      allowed_units: Array.isArray(t.allowed_units) ? t.allowed_units : [],
      default_unit: t.default_unit || null,
    })),
  };
}

async function obterTiposAnuncio(clienteId, mlUserId = null) {
  const resp = await mlFetch(clienteId, `/sites/${SITE_ID}/listing_types`, { mlUserId });
  if (!resp.ok) {
    return mapearErroMl(resp.data, resp.status);
  }
  // Só Clássico e Premium, nessa ordem (os outros tipos não servem à operação).
  const types = Array.isArray(resp.data) ? resp.data : [];
  const ordem = ["gold_special", "gold_pro"];
  return {
    ok: true,
    listingTypes: types
      .filter((t) => t && tipoAnuncioPermitido(t.id))
      .sort((a, b) => ordem.indexOf(a.id) - ordem.indexOf(b.id))
      .map((t) => ({ id: t.id, name: t.id === "gold_special" ? "Clássico" : "Premium" })),
  };
}

// -----------------------------------------------------------------------------
// Persistência
// -----------------------------------------------------------------------------
// -----------------------------------------------------------------------------
// Preços por quantidade B2B
// -----------------------------------------------------------------------------
function obterPrecoStandardBase(data) {
  const prices = Array.isArray(data && data.prices) ? data.prices : [];
  return (
    prices.find((price) => {
      if (!price || price.type !== "standard" || !price.id) return false;
      const conditions = price.conditions || {};
      const contexts = Array.isArray(conditions.context_restrictions)
        ? conditions.context_restrictions
        : [];
      return (
        contexts.length === 0 &&
        (conditions.min_purchase_unit == null ||
          conditions.min_purchase_unit === "")
      );
    }) || null
  );
}

function obterFaixasB2B(data) {
  const prices = Array.isArray(data && data.prices) ? data.prices : [];
  return prices
    .filter((price) => {
      const conditions = (price && price.conditions) || {};
      const contexts = Array.isArray(conditions.context_restrictions)
        ? conditions.context_restrictions
        : [];
      return (
        price &&
        price.type === "standard" &&
        conditions.min_purchase_unit != null &&
        PRECO_ATACADO_CONTEXTOS.every((contexto) =>
          contexts.includes(contexto)
        )
      );
    })
    .map((price) => ({
      quantidadeMinima: Number(price.conditions.min_purchase_unit),
      precoUnitario: Number(price.amount),
      moeda: price.currency_id || null,
    }))
    .sort((a, b) => a.quantidadeMinima - b.quantidadeMinima);
}

function montarPayloadPrecoAtacado(precoStandardId, faixas, moeda) {
  return {
    prices: [
      { id: String(precoStandardId) },
      ...faixas.map((faixa) => ({
        amount: faixa.precoUnitario,
        currency_id: moeda,
        conditions: {
          context_restrictions: [...PRECO_ATACADO_CONTEXTOS],
          min_purchase_unit: faixa.quantidadeMinima,
        },
      })),
    ],
  };
}

function erroPrecoAtacado(codigo, motivo, extra) {
  return {
    ok: false,
    codigo,
    motivo,
    ...(extra || {}),
  };
}

function faixasConfirmadas(faixasEsperadas, faixasRecebidas, moeda) {
  if (faixasEsperadas.length !== faixasRecebidas.length) return false;
  return faixasEsperadas.every((esperada, index) => {
    const recebida = faixasRecebidas[index];
    return (
      recebida &&
      recebida.quantidadeMinima === esperada.quantidadeMinima &&
      recebida.precoUnitario === esperada.precoUnitario &&
      recebida.moeda === moeda
    );
  });
}

async function cadastrarPrecosAtacado({
  clienteId,
  itemId,
  precoAtacado,
  precoNormal,
  moeda,
  mlUserId = null,
}) {
  const id = String(itemId || "").trim();
  if (!id) {
    return erroPrecoAtacado(
      "ITEM_ID_AUSENTE",
      "O anúncio foi criado sem um ITEM_ID válido para cadastrar o preço de atacado."
    );
  }

  let pricesResp;
  try {
    pricesResp = await mlFetch(
      clienteId,
      `/items/${encodeURIComponent(id)}/prices`,
      { headers: { "show-all-prices": "true" }, mlUserId }
    );
  } catch (err) {
    return erroPrecoAtacado(
      "PRECO_ATACADO_CONSULTA",
      err.message || "Não foi possível consultar o preço padrão do anúncio."
    );
  }
  if (!pricesResp.ok) {
    const mapped = mapearErroMl(pricesResp.data, pricesResp.status);
    return erroPrecoAtacado(
      "PRECO_ATACADO_CONSULTA",
      "Não foi possível consultar o preço padrão do anúncio.",
      { statusMl: pricesResp.status, erros: mapped.erros }
    );
  }

  const standard = obterPrecoStandardBase(pricesResp.data);
  if (!standard) {
    return erroPrecoAtacado(
      "PRECO_STANDARD_NAO_ENCONTRADO",
      "O preço standard do anúncio não foi encontrado."
    );
  }

  const precoStandard = Number(standard.amount);
  const precoInformado = Number(precoNormal);
  const precoBase = Number.isFinite(precoStandard)
    ? precoStandard
    : precoInformado;
  const moedaStandard = String(standard.currency_id || "").trim();
  const moedaInformada = String(moeda || "").trim();
  const moedaBase = moedaStandard || moedaInformada;
  if (
    !moedaBase ||
    (moedaStandard && moedaInformada && moedaStandard !== moedaInformada)
  ) {
    return erroPrecoAtacado(
      "MOEDA_PRECO_ATACADO_INVALIDA",
      "O preço normal e as faixas de atacado devem usar a mesma moeda."
    );
  }

  const errosValidacao = validarPrecoAtacado(precoAtacado, precoBase);
  if (errosValidacao.length) {
    return erroPrecoAtacado(
      "VALIDACAO_PRECO_ATACADO",
      errosValidacao[0].mensagem,
      { erros: errosValidacao, http: 400 }
    );
  }

  const faixas = normalizarFaixasPrecoAtacado(precoAtacado);
  const payload = montarPayloadPrecoAtacado(standard.id, faixas, moedaBase);
  let postResp;
  try {
    postResp = await mlFetch(
      clienteId,
      `/items/${encodeURIComponent(id)}/prices/standard/quantity`,
      {
        method: "POST",
        body: JSON.stringify(payload),
        mlUserId,
      }
    );
  } catch (err) {
    return erroPrecoAtacado(
      "PRECO_ATACADO_GRAVACAO",
      err.message || "Não foi possível cadastrar os preços de atacado.",
      { faixas }
    );
  }
  if (!postResp.ok) {
    const mapped = mapearErroMl(postResp.data, postResp.status);
    return erroPrecoAtacado(
      "PRECO_ATACADO_GRAVACAO",
      "Não foi possível cadastrar os preços de atacado.",
      {
        statusMl: postResp.status,
        erros: mapped.erros,
        faixas,
      }
    );
  }

  let confirmResp;
  try {
    confirmResp = await mlFetch(
      clienteId,
      `/items/${encodeURIComponent(id)}/prices`,
      { headers: { "show-all-prices": "true" }, mlUserId }
    );
  } catch (err) {
    return erroPrecoAtacado(
      "PRECO_ATACADO_CONFIRMACAO",
      err.message || "Não foi possível confirmar os preços de atacado.",
      { faixas }
    );
  }
  if (!confirmResp.ok) {
    return erroPrecoAtacado(
      "PRECO_ATACADO_CONFIRMACAO",
      "Não foi possível confirmar os preços de atacado cadastrados.",
      { statusMl: confirmResp.status, faixas }
    );
  }

  const confirmadas = obterFaixasB2B(confirmResp.data);
  if (!faixasConfirmadas(faixas, confirmadas, moedaBase)) {
    return erroPrecoAtacado(
      "PRECO_ATACADO_DIVERGENTE",
      "O Mercado Livre não confirmou todas as faixas de preço de atacado.",
      { faixas, faixasConfirmadas: confirmadas }
    );
  }

  return {
    ok: true,
    faixas: confirmadas.map(({ quantidadeMinima, precoUnitario }) => ({
      quantidadeMinima,
      precoUnitario,
    })),
    moeda: moedaBase,
  };
}

async function salvarPublicacao({
  clienteId,
  clienteSlug,
  clienteContaId = null,
  mlUserId,
  itemId,
  permalink,
  status,
  titulo,
  categoryId,
  payload,
  resposta,
  erro,
  createdBy,
  precoAtacadoStatus,
  precoAtacadoConfig,
  precoAtacadoErro,
}) {
  await ensureSchema();
  const { rows } = await db.query(
    `INSERT INTO meli_anuncio_publicacoes (
       cliente_id, cliente_slug, cliente_conta_id, ml_user_id, item_id, permalink, status,
       titulo, category_id, payload_json, resposta_json, erro_json, created_by,
       preco_atacado_status, preco_atacado_config_json, preco_atacado_erro_json
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     RETURNING id, item_id, permalink, status, created_at;`,
    [
      clienteId,
      clienteSlug,
      clienteContaId || null,
      mlUserId ? String(mlUserId) : null,
      itemId || null,
      permalink || null,
      status || null,
      titulo || null,
      categoryId || null,
      JSON.stringify(payload || {}),
      resposta ? JSON.stringify(resposta) : null,
      erro ? JSON.stringify(erro) : null,
      createdBy || null,
      precoAtacadoStatus || null,
      precoAtacadoConfig ? JSON.stringify(precoAtacadoConfig) : null,
      precoAtacadoErro ? JSON.stringify(precoAtacadoErro) : null,
    ]
  );
  return rows[0] || null;
}

async function atualizarPrecoAtacadoPublicacao({
  clienteId,
  itemId,
  status,
  config,
  erro,
}) {
  await ensureSchema();
  const { rows } = await db.query(
    `UPDATE meli_anuncio_publicacoes
        SET preco_atacado_status = $3,
            preco_atacado_config_json = $4,
            preco_atacado_erro_json = $5,
            updated_at = NOW()
      WHERE id = (
        SELECT id
          FROM meli_anuncio_publicacoes
         WHERE cliente_id = $1 AND item_id = $2
         ORDER BY created_at DESC
         LIMIT 1
      )
      RETURNING id;`,
    [
      clienteId,
      String(itemId),
      status,
      config ? JSON.stringify(config) : null,
      erro ? JSON.stringify(erro) : null,
    ]
  );
  return rows[0] || null;
}

async function upsertCatalogoLocal(clienteId, clienteSlug, item, clienteContaId = null, mlUserId = null) {
  if (!item || !item.id) return;
  try {
    const pictures = (Array.isArray(item.pictures) ? item.pictures : [])
      .map((p) => p && (p.secure_url || p.url || p.source))
      .filter(Boolean);

    await anunciosService.upsertAnuncios([
      {
        cliente_id: clienteId,
        cliente_slug: clienteSlug,
        cliente_conta_id: clienteContaId || null,
        ml_user_id: mlUserId != null ? String(mlUserId) : null,
        item_id: item.id,
        sku: item.seller_custom_field || null,
        titulo: item.title || null,
        marca: null,
        modelo: null,
        preco: item.price != null ? item.price : null,
        preco_original: item.original_price != null ? item.original_price : null,
        moeda: item.currency_id || null,
        estoque:
          item.available_quantity != null ? item.available_quantity : null,
        vendidos: item.sold_quantity != null ? item.sold_quantity : 0,
        status: item.status || null,
        sub_status: Array.isArray(item.sub_status)
          ? item.sub_status.join(",")
          : item.sub_status || null,
        listing_type_id: item.listing_type_id || null,
        category_id: item.category_id || null,
        permalink: item.permalink || null,
        thumbnail: item.secure_thumbnail || item.thumbnail || pictures[0] || null,
        pictures_count: pictures.length,
        pictures_json: pictures,
        logistic_type:
          (item.shipping && item.shipping.logistic_type) || null,
        is_full:
          item.shipping && item.shipping.logistic_type === "fulfillment",
        attributes_json: Array.isArray(item.attributes) ? item.attributes : [],
        health: typeof item.health === "number" ? item.health : null,
        score_venforce: null,
        score_motivo: "Criado via VenForce",
      },
    ]);
  } catch (err) {
    console.warn(
      "[meli-criacao] falha ao upsert local (não bloqueia):",
      err.message
    );
  }
}

// -----------------------------------------------------------------------------
// Publicação principal
// -----------------------------------------------------------------------------
async function createMercadoLivreItem({
  clienteId,
  clienteSlug,
  clienteContaId = null,
  dados,
  createdBy,
  statusConta: statusPronto = null,
}) {
  await ensureSchema();

  const statusConta = statusPronto || await obterStatusConta(clienteId, clienteContaId);
  if (!statusConta.ok || !statusConta.tokenValido) {
    return {
      ok: false,
      codigo: statusConta.codigo || "NO_TOKEN",
      motivo: statusConta.motivo || "Conta ML indisponível.",
      http: 400,
    };
  }
  if (!statusConta.podePublicar) {
    return {
      ok: false,
      codigo: "seller.unable_to_list",
      motivo: "Esta conta não está apta a publicar anúncios no Mercado Livre.",
      erros: [
        {
          codigo: "seller.unable_to_list",
          campo: null,
          mensagem: "Conta sem permissão de listagem.",
          sugestao:
            "Verifique o status da conta no Mercado Livre (site_status) e tente novamente.",
        },
      ],
      http: 403,
    };
  }
  if (
    dados &&
    dados.precoAtacado &&
    dados.precoAtacado.habilitado &&
    !statusConta.precoAtacadoElegivel
  ) {
    return {
      ok: false,
      codigo: "PRECO_ATACADO_NAO_ELEGIVEL",
      motivo:
        "Esta conta não está habilitada para preços de atacado do Mercado Livre.",
      erros: [
        {
          codigo: "PRECO_ATACADO_NAO_ELEGIVEL",
          campo: "precoAtacado",
          mensagem:
            "O vendedor precisa possuir a tag business para oferecer preço de atacado.",
          sugestao:
            "Desative o preço de atacado ou use uma conta elegível para vendas B2B.",
        },
      ],
      http: 403,
    };
  }

  // Variações: no modelo novo viram uma família de anúncios (publicarAnuncio);
  // no clássico, o array variations do próprio anúncio.
  if (familia.variacoesDe(dados).length) {
    if (statusConta.modeloUserProducts) {
      return publicarAnuncio({ clienteId, clienteSlug, clienteContaId, dados, createdBy });
    }
    dados = familia.dadosClassicosComVariacoes(dados);
  }
  dados = completarLojaOficial(dados, statusConta);
  const opcoesModelo = {
    modeloUserProducts: !!statusConta.modeloUserProducts,
    lojaOficialObrigatoria: !!statusConta.contaMarca,
  };
  const errosValidacao = validarDadosPublicacao(dados, opcoesModelo);
  if (errosValidacao.length) {
    return {
      ok: false,
      codigo: "VALIDACAO",
      motivo: errosValidacao[0].mensagem,
      erros: errosValidacao.map((e) => ({
        codigo: "validation",
        campo: e.campo,
        mensagem: e.mensagem,
        sugestao: e.sugestao,
      })),
      http: 400,
    };
  }

  const payload = montarPayloadItem(dados, opcoesModelo);
  const description = String((dados && dados.description) || "").trim();

  // 1) Cria o item (sem descrição)
  let createResp;
  try {
    createResp = await mlFetch(clienteId, "/items", {
      method: "POST",
      body: JSON.stringify(payload),
      mlUserId: statusConta.mlUserId,
    });
  } catch (err) {
    await salvarPublicacao({
      clienteId,
      clienteSlug,
      clienteContaId: statusConta.contaId,
      mlUserId: statusConta.mlUserId,
      status: "error",
      titulo: payload.title || payload.family_name,
      categoryId: payload.category_id,
      payload,
      erro: { message: err.message },
      createdBy,
    });
    return {
      ok: false,
      codigo: "ML_FETCH_ERROR",
      motivo: err.message || "Falha de comunicação com o Mercado Livre.",
      http: 502,
    };
  }

  if (!createResp.ok) {
    const mapped = mapearErroMl(createResp.data, createResp.status);
    await salvarPublicacao({
      clienteId,
      clienteSlug,
      clienteContaId: statusConta.contaId,
      mlUserId: statusConta.mlUserId,
      status: "error",
      titulo: payload.title || payload.family_name,
      categoryId: payload.category_id,
      payload,
      erro: mapped,
      createdBy,
    });
    return { ...mapped, http: createResp.status || 400 };
  }

  const item = createResp.data || {};
  const itemId = item.id;
  const permalink = item.permalink || null;

  // 2) Preços por quantidade B2B, quando solicitados.
  const precoAtacadoSolicitado = !!(
    dados &&
    dados.precoAtacado &&
    dados.precoAtacado.habilitado
  );
  let precoAtacadoResultado = null;
  if (precoAtacadoSolicitado) {
    try {
      precoAtacadoResultado = await cadastrarPrecosAtacado({
        clienteId,
        itemId,
        precoAtacado: dados.precoAtacado,
        precoNormal: dados.price,
        moeda: dados.currency_id,
        mlUserId: statusConta.mlUserId,
      });
    } catch (err) {
      precoAtacadoResultado = erroPrecoAtacado(
        "PRECO_ATACADO_ERRO_INTERNO",
        err.message || "Não foi possível cadastrar os preços de atacado."
      );
    }
  }

  // 3) Descrição em etapa separada
  let descricaoOk = !description;
  let descricaoErro = null;
  if (description && itemId) {
    try {
      const descResp = await mlFetch(
        clienteId,
        `/items/${encodeURIComponent(itemId)}/description`,
        {
          method: "POST",
          body: JSON.stringify({ plain_text: description }),
          mlUserId: statusConta.mlUserId,
        }
      );
      if (descResp.ok) {
        descricaoOk = true;
      } else {
        descricaoErro = mapearErroMl(descResp.data, descResp.status);
      }
    } catch (err) {
      descricaoErro = {
        ok: false,
        codigo: "DESCRIPTION_ERROR",
        motivo: err.message || "Falha ao salvar a descrição.",
      };
    }
  }

  const registro = await salvarPublicacao({
    clienteId,
    clienteSlug,
    clienteContaId: statusConta.contaId,
    mlUserId: statusConta.mlUserId,
    itemId,
    permalink,
    status: item.status || "active",
    titulo: item.title || payload.title || payload.family_name,
    categoryId: item.category_id || payload.category_id,
    payload,
    resposta: item,
    createdBy,
    precoAtacadoStatus: !precoAtacadoSolicitado
      ? "nao_solicitado"
      : precoAtacadoResultado && precoAtacadoResultado.ok
        ? "salvo"
        : "erro",
    precoAtacadoConfig: precoAtacadoSolicitado
      ? {
          habilitado: true,
          faixas: normalizarFaixasPrecoAtacado(dados.precoAtacado),
        }
      : null,
    precoAtacadoErro:
      precoAtacadoSolicitado &&
      precoAtacadoResultado &&
      !precoAtacadoResultado.ok
        ? {
            ...precoAtacadoResultado,
            motivo:
              "Anúncio criado, mas não foi possível cadastrar os preços de atacado.",
            detalhe: precoAtacadoResultado.motivo,
          }
        : null,
  });

  await upsertCatalogoLocal(clienteId, clienteSlug, item, statusConta.contaId, statusConta.mlUserId);

  return {
    ok: true,
    item_id: itemId,
    permalink,
    status: item.status || null,
    listing_type_id: item.listing_type_id || payload.listing_type_id,
    category_id: item.category_id || payload.category_id,
    descricaoSalva: descricaoOk,
    descricaoErro: descricaoErro,
    precoAtacadoSolicitado,
    precoAtacadoSalvo: precoAtacadoSolicitado
      ? !!(precoAtacadoResultado && precoAtacadoResultado.ok)
      : null,
    precoAtacadoErro:
      precoAtacadoSolicitado &&
      precoAtacadoResultado &&
      !precoAtacadoResultado.ok
        ? {
            ...precoAtacadoResultado,
            motivo:
              "Anúncio criado, mas não foi possível cadastrar os preços de atacado.",
            detalhe: precoAtacadoResultado.motivo,
          }
        : null,
    precoAtacadoFaixas: precoAtacadoSolicitado
      ? (precoAtacadoResultado && precoAtacadoResultado.faixas) ||
        normalizarFaixasPrecoAtacado(dados.precoAtacado)
      : [],
    publicacaoId: registro && registro.id,
    mlUserId: statusConta.mlUserId,
    price: item.price != null ? item.price : payload.price,
    item,
  };
}

// -----------------------------------------------------------------------------
// Publicação com variações
// -----------------------------------------------------------------------------
// Modelo novo (User Products): cada variação vira um POST /items com o mesmo
// family_name — o ML agrupa na família. Antes de escrever, TODAS passam pelo
// /items/validate (uma recusa não deixa a família pela metade por erro de
// cadastro). Se o POST de uma falhar mesmo assim, as já criadas voltam em
// `itens` e, na próxima tentativa (`jaPublicados`), não são recriadas.
// Modelo clássico: um anúncio só, com o array variations.
async function publicarAnuncio({ clienteId, clienteSlug, clienteContaId = null, dados, createdBy, jaPublicados = [] }) {
  const variacoes = familia.variacoesDe(dados);
  if (!variacoes.length) {
    const r = await createMercadoLivreItem({ clienteId, clienteSlug, clienteContaId, dados, createdBy });
    if (!r.ok) return r;
    return { ...r, itens: [{ chave: "unico", rotulo: null, item_id: r.item_id, permalink: r.permalink, status: r.status, preco: r.price }] };
  }

  const statusConta = await obterStatusConta(clienteId, clienteContaId);
  if (!statusConta.modeloUserProducts) {
    const r = await createMercadoLivreItem({ clienteId, clienteSlug, clienteContaId, dados, createdBy, statusConta });
    if (!r.ok) return r;
    return { ...r, itens: [{ chave: "unico", rotulo: null, item_id: r.item_id, permalink: r.permalink, status: r.status, preco: r.price }] };
  }

  // Regras da família inteira (combinações repetidas etc.) antes de tudo.
  const geral = validarDadosPublicacao(completarLojaOficial(dados, statusConta), {
    modeloUserProducts: true, lojaOficialObrigatoria: !!statusConta.contaMarca,
  }).filter((e) => e.campo === "variations");
  if (geral.length) {
    return {
      ok: false, codigo: "VALIDACAO", motivo: geral[0].mensagem, http: 400,
      erros: geral.map((e) => ({ codigo: "validation", campo: e.campo, mensagem: e.mensagem, sugestao: e.sugestao })),
      itens: [],
    };
  }

  const feitos = new Map((Array.isArray(jaPublicados) ? jaPublicados : []).filter((i) => i && i.item_id).map((i) => [i.chave, i]));
  const pendentes = variacoes
    .map((v, i) => ({ v, i, chave: familia.chaveDaVariacao(v, i), rotulo: familia.rotuloDaVariacao(v) }))
    .filter((x) => !feitos.has(x.chave));

  // 1) Todas no /items/validate.
  const recusas = [];
  for (const x of pendentes) {
    const r = await validarNoMercadoLivre({
      clienteId, clienteContaId, dados: familia.dadosDaVariacao(dados, x.v), statusConta,
    });
    if (!r.ok) return { ...r, itens: [...feitos.values()] };
    if (!r.valido) {
      for (const e of r.erros || []) recusas.push({ ...e, mensagem: `Variação ${x.i + 1}${x.rotulo ? ` (${x.rotulo})` : ""}: ${e.mensagem}` });
    }
  }
  if (recusas.length) {
    return { ok: false, codigo: "VALIDACAO_ML", motivo: recusas[0].mensagem, erros: recusas, http: 400, itens: [...feitos.values()] };
  }

  // 2) Um POST por variação, na ordem.
  const itens = variacoes.map((v, i) => feitos.get(familia.chaveDaVariacao(v, i))).filter(Boolean);
  let primeiro = null;
  for (const x of pendentes) {
    const r = await createMercadoLivreItem({
      clienteId, clienteSlug, clienteContaId, dados: familia.dadosDaVariacao(dados, x.v), createdBy, statusConta,
    });
    if (!r.ok) {
      const prefixo = `Variação ${x.i + 1}${x.rotulo ? ` (${x.rotulo})` : ""}: `;
      return {
        ...r,
        motivo: prefixo + (r.motivo || "o Mercado Livre recusou."),
        erros: (r.erros || []).map((e) => ({ ...e, mensagem: prefixo + e.mensagem })),
        itens,
        parcial: itens.length > 0,
      };
    }
    if (!primeiro) primeiro = r;
    itens.push({ chave: x.chave, rotulo: x.rotulo, item_id: r.item_id, permalink: r.permalink, status: r.status, preco: r.price });
  }
  // Ordem da tela (as já publicadas antes entram no lugar delas).
  const ordem = new Map(variacoes.map((v, i) => [familia.chaveDaVariacao(v, i), i]));
  itens.sort((a, b) => (ordem.get(a.chave) ?? 0) - (ordem.get(b.chave) ?? 0));
  const base = primeiro || {};
  return {
    ok: true,
    item_id: itens[0] && itens[0].item_id,
    permalink: itens[0] && itens[0].permalink,
    status: itens[0] && itens[0].status,
    descricaoSalva: base.descricaoSalva != null ? base.descricaoSalva : true,
    descricaoErro: base.descricaoErro || null,
    precoAtacadoSolicitado: !!base.precoAtacadoSolicitado,
    precoAtacadoSalvo: base.precoAtacadoSalvo != null ? base.precoAtacadoSalvo : null,
    precoAtacadoErro: base.precoAtacadoErro || null,
    publicacaoId: base.publicacaoId || null,
    mlUserId: statusConta.mlUserId,
    itens,
  };
}

// Checagem no Mercado Livre SEM publicar: POST /items/validate com o mesmo
// payload do POST /items. 204 = o ML aceitaria; 400 = lista de causas, já
// traduzidas por mapearErroMl para o campo do formulário. Não grava nada.
// Ver documentacao_api_meli/validador-de-publicacoes.md.
async function validarNoMercadoLivre({ clienteId, clienteContaId = null, dados, statusConta: statusPronto = null }) {
  const statusConta = statusPronto || await obterStatusConta(clienteId, clienteContaId);
  if (!statusConta.ok || !statusConta.tokenValido) {
    return {
      ok: false,
      codigo: statusConta.codigo || "NO_TOKEN",
      motivo: statusConta.motivo || "Conta ML indisponível.",
      erros: [],
      http: 400,
    };
  }
  dados = completarLojaOficial(dados, statusConta);
  const opcoesModelo = {
    modeloUserProducts: !!statusConta.modeloUserProducts,
    lojaOficialObrigatoria: !!statusConta.contaMarca,
  };
  const variacoes = familia.variacoesDe(dados);
  if (variacoes.length && opcoesModelo.modeloUserProducts) {
    return validarFamiliaNoMercadoLivre({ clienteId, clienteContaId, dados, statusConta, opcoesModelo, variacoes });
  }
  if (variacoes.length) dados = familia.dadosClassicosComVariacoes(dados);
  const errosLocais = validarDadosPublicacao(dados, opcoesModelo);
  if (errosLocais.length) {
    return {
      ok: true,
      valido: false,
      origem: "local",
      codigo: "VALIDACAO",
      motivo: errosLocais[0].mensagem,
      erros: errosLocais.map((e) => ({
        codigo: "validation", campo: e.campo, mensagem: e.mensagem, sugestao: e.sugestao,
      })),
      modeloUserProducts: opcoesModelo.modeloUserProducts,
    };
  }

  const payload = montarPayloadItem(dados, opcoesModelo);
  let resp;
  try {
    resp = await mlFetch(clienteId, "/items/validate", {
      method: "POST",
      body: JSON.stringify(payload),
      mlUserId: statusConta.mlUserId,
    });
  } catch (err) {
    return {
      ok: false,
      codigo: "ML_FETCH_ERROR",
      motivo: err.message || "Falha de comunicação com o Mercado Livre.",
      erros: [],
      http: 502,
    };
  }
  if (resp.ok) {
    return { ok: true, valido: true, erros: [], modeloUserProducts: opcoesModelo.modeloUserProducts };
  }
  if (resp.status >= 500) {
    return {
      ok: false,
      codigo: "ML_INDISPONIVEL",
      motivo: "O Mercado Livre não respondeu à validação. Tente de novo em instantes.",
      erros: [],
      http: 502,
    };
  }
  // O /items/validate devolve 400 também quando só há avisos (type "warning",
  // ex.: "shipping.lost_me1_by_user" em conta sem ME1), que não impedem o
  // POST /items. Só avisos = aceitaria, com os avisos à parte.
  const causas = Array.isArray(resp.data && resp.data.cause) ? resp.data.cause : [];
  if (resp.status === 400 && causas.length && causas.every((c) => c && c.type === "warning")) {
    return {
      ok: true,
      valido: true,
      erros: [],
      avisos: causas.map((c) => ({ codigo: c.code || null, mensagem: c.message || "" })),
      modeloUserProducts: opcoesModelo.modeloUserProducts,
    };
  }
  // A recusa do ML é a resposta esperada desta checagem: ok:true, valido:false.
  const mapped = mapearErroMl(resp.data, resp.status);
  return {
    ok: true,
    valido: false,
    origem: "mercado_livre",
    codigo: mapped.codigo,
    motivo: mapped.motivo,
    erros: mapped.erros || [],
    modeloUserProducts: opcoesModelo.modeloUserProducts,
  };
}

// Modelo novo com variações: cada variação é checada como o anúncio que vai
// virar. As recusas voltam com "Variação N (rótulo):" na frente.
async function validarFamiliaNoMercadoLivre({ clienteId, clienteContaId, dados, statusConta, opcoesModelo, variacoes }) {
  const geral = validarDadosPublicacao(dados, opcoesModelo).filter((e) => e.campo === "variations");
  if (geral.length) {
    return {
      ok: true, valido: false, origem: "local", codigo: "VALIDACAO", motivo: geral[0].mensagem,
      erros: geral.map((e) => ({ codigo: "validation", campo: e.campo, mensagem: e.mensagem, sugestao: e.sugestao })),
      modeloUserProducts: true,
    };
  }
  const erros = [];
  const avisos = [];
  let origem = null;
  for (let i = 0; i < variacoes.length; i += 1) {
    const v = variacoes[i];
    const rotulo = familia.rotuloDaVariacao(v);
    const prefixo = `Variação ${i + 1}${rotulo ? ` (${rotulo})` : ""}: `;
    const r = await validarNoMercadoLivre({
      clienteId, clienteContaId, dados: familia.dadosDaVariacao(dados, v), statusConta,
    });
    if (!r.ok) return r;
    for (const a of r.avisos || []) avisos.push({ ...a, mensagem: prefixo + a.mensagem });
    if (!r.valido) {
      origem = origem === "mercado_livre" ? origem : r.origem;
      for (const e of r.erros || []) erros.push({ ...e, mensagem: prefixo + e.mensagem });
    }
  }
  if (!erros.length) {
    return { ok: true, valido: true, erros: [], avisos, variacoes: variacoes.length, modeloUserProducts: true };
  }
  return {
    ok: true, valido: false, origem, codigo: "VALIDACAO", motivo: erros[0].mensagem, erros, avisos,
    variacoes: variacoes.length, modeloUserProducts: true,
  };
}

async function retryPrecosAtacado({ clienteId, itemId, dados, clienteContaId = null }) {
  await ensureSchema();

  const id = String(itemId || "").trim();
  if (!id) {
    return {
      ok: false,
      codigo: "ITEM_ID_AUSENTE",
      motivo: "Informe o ITEM_ID para cadastrar os preços de atacado.",
      http: 400,
    };
  }

  const recebido =
    dados && dados.precoAtacado
      ? dados.precoAtacado
      : {
          habilitado: true,
          faixas: dados && dados.faixas,
        };
  const config = {
    habilitado: true,
    faixas: normalizarFaixasPrecoAtacado({
      ...recebido,
      habilitado: true,
    }),
  };

  const statusConta = await obterStatusConta(clienteId, clienteContaId);
  if (!statusConta.ok || !statusConta.tokenValido) {
    const falha = {
      ok: false,
      codigo: statusConta.codigo || "NO_TOKEN",
      motivo: statusConta.motivo || "Conta ML indisponível.",
      http: 400,
    };
    await atualizarPrecoAtacadoPublicacao({
      clienteId,
      itemId: id,
      status: "erro",
      config,
      erro: falha,
    });
    return falha;
  }
  if (!statusConta.precoAtacadoElegivel) {
    const falha = {
      ok: false,
      codigo: "PRECO_ATACADO_NAO_ELEGIVEL",
      motivo:
        "O vendedor precisa possuir a tag business para oferecer preço de atacado.",
      http: 403,
    };
    await atualizarPrecoAtacadoPublicacao({
      clienteId,
      itemId: id,
      status: "erro",
      config,
      erro: falha,
    });
    return falha;
  }

  const resultado = await cadastrarPrecosAtacado({
    clienteId,
    itemId: id,
    precoAtacado: config,
    mlUserId: statusConta.mlUserId,
  });

  await atualizarPrecoAtacadoPublicacao({
    clienteId,
    itemId: id,
    status: resultado.ok ? "salvo" : "erro",
    config,
    erro: resultado.ok ? null : resultado,
  });

  if (!resultado.ok) {
    return {
      ...resultado,
      http: resultado.http || (resultado.statusMl >= 500 ? 502 : 400),
      item_id: id,
      precoAtacadoSalvo: false,
      precoAtacadoFaixas: resultado.faixas || config.faixas,
    };
  }

  return {
    ok: true,
    item_id: id,
    precoAtacadoSalvo: true,
    precoAtacadoErro: null,
    precoAtacadoFaixas: resultado.faixas,
  };
}

module.exports = {
  ensureSchema,
  obterStatusConta,
  buscarCategorias,
  obterAtributosCategoria,
  obterSaleTermsCategoria,
  obterTiposAnuncio,
  validarDadosPublicacao,
  validarPrecoAtacado,
  normalizarFaixasPrecoAtacado,
  montarAtributo,
  montarPayloadItem,
  completarLojaOficial,
  montarPayloadPrecoAtacado,
  cadastrarPrecosAtacado,
  mapearErroMl,
  createMercadoLivreItem,
  publicarAnuncio,
  validarNoMercadoLivre,
  retryPrecosAtacado,
  ERROS_CONHECIDOS,
  TITLE_MAX,
  PRECO_ATACADO_MAX_FAIXAS,
};
