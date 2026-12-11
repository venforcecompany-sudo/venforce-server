/*
 * Anúncios ML — LISTAGEM UNIFICADA.
 *
 * A tela tinha duas listagens ("Famílias" e "Sem agrupamento"), cada uma com
 * paginação própria, e um anúncio trocava de bloco quando o Mercado Livre
 * migrava o item para o modelo de User Products — sem nada ter mudado no
 * anúncio. A família é forma de agrupamento interno do ML, não categoria de
 * tela. Ver docs/AUDITORIA_ANUNCIOS_ML_LISTAGEM_UNIFICADA.md.
 *
 * O que só um navegador comprova, e por isso está aqui:
 *
 *   · existe UMA lista: agrupador e anúncio individual são linhas irmãs da
 *     mesma tabela, na mesma grade, sem aba, sem segundo container e sem
 *     segunda paginação;
 *   · a tela NÃO chama mais GET /anuncios-meli? (a listagem plana) — se
 *     chamasse, seria a segunda lista voltando;
 *   · o estoque do agrupador é a SOMA dos MLBUs, e não a soma dos MLBs: o
 *     fixture tem um MLBU com 2 anúncios de propósito, então somar por MLB
 *     daria 400 onde o certo é 300;
 *   · só o agrupador e o anúncio LEGADO com variações (variations_count > 0)
 *     expandem; um anúncio simples abre o modal direto, sem chevron nenhum;
 *   · o anúncio legado (item_id -> variations[] do ML, sem User Product)
 *     expande as variações DIRETO como filhas da própria linha — nenhum
 *     nível de família/UP fake entre elas. O clique fica no botão-toggle, não
 *     na linha (que continua abrindo o modal como qualquer outra);
 *   · nenhum PAINEL abre sozinho (ver MLBs, editar estoque continuam exigindo
 *     clique) — mas o DETALHE de cada agrupador visível é buscado sozinho em
 *     BACKGROUND assim que a página pinta, só para somar as métricas 7d na
 *     linha-mãe sem exigir clique nenhum; a primeira expansão de verdade
 *     reaproveita esse cache (gasta 0 requisições de detalhe) e busca só a
 *     margem, que o pré-carregamento NUNCA pede;
 *   · colapsar e reabrir o mesmo agrupador NÃO gasta requisição (cache);
 *   · abrir o agrupador A e o B antes de A responder não deixa a resposta
 *     atrasada de A pintar o painel de B (guarda por family_id);
 *   · trocar de conta invalida o cache — o agrupador do contexto anterior não
 *     pode reaparecer com os dados velhos (guarda de época);
 *   · a hierarquia da TELA é a da listagem oficial do ML, agrupador ->
 *     variação -> MLB, e o peso de cada nível importa: a variação se chama
 *     pelo NOME amigável ("Azul P") e o MLBU é legenda do tamanho de um SKU.
 *     Já houve os dois extremos aqui — uma faixa "PRODUTO MLBU-…" com o MLBU
 *     de manchete, e nenhum cabeçalho — e nenhum dos dois é o que se quer;
 *   · o nome da variação sai do TÍTULO, pela composição que o ML documenta
 *     (title = family_name + valores dos atributos que variam), e quando o
 *     título não está nessa forma o nome é o título INTEIRO — nunca um recorte
 *     adivinhado;
 *   · o identificador que a linha principal mostra é o do AGRUPADOR;
 *   · uma variação com 2 MLBs aparece UMA vez, com os dois anúncios abaixo
 *     dela e Clássico antes de Premium — sem depender disso: o padrão é
 *     preferência de ordem, e 1 ou 3 MLBs continuam funcionando;
 *   · clicar numa linha MLB do agrupador abre o MESMO modal da lista;
 *   · o estoque se edita NA LINHA do MLB, e o efeito respeita a regra do ML:
 *     available_quantity é replicado entre os itens do mesmo user_product_id,
 *     então salvar pelo Clássico move o Premium da mesma variação junto — e
 *     só ele, nunca outra variação da família. A lista de irmãos vem do
 *     servidor; o agregado do agrupador é recalculado somando por MLBU;
 *   · sair do campo de estoque NÃO salva (só Enter salva): é escrita num
 *     anúncio real, e uma recusa do ML devolve a célula ao valor anterior;
 *   · a capa do agrupador é a que o backend escolheu (cover.thumbnail):
 *     aparece com ele FECHADO, sobrevive à expansão e acompanha a busca — o
 *     front nunca recalcula a capa a partir dos itens;
 *   · NENHUM card de KPI fica desabilitado (era metade deles, em cada aba), e
 *     clicar num card recorta a lista única;
 *   · Métricas últ. 7 dias (views/vendas/conversão) e Margem são colunas
 *     PRÓPRIAS, carregadas DEPOIS que a linha já está na tela — nunca
 *     bloqueiam a abertura da página nem a expansão de um agrupador. A
 *     célula nasce "carregando" e se resolve sozinha quando a resposta
 *     chega; falha vira "—", nunca fica presa;
 *   · a busca de performance dos itens AVULSOS só pede os visíveis da
 *     página atual, sempre métricas + margem juntas;
 *   · a soma de métricas 7d do AGRUPADOR aparece sozinha, em background,
 *     assim que a família aparece na página — sem exigir clique. Ela nasce
 *     "carregando" (nunca uma soma parcial) e vira "—" só se a busca
 *     realmente falhar. Expandir de verdade não refaz essa chamada — só
 *     busca a margem que falta, e só dos filhos daquela família (nenhuma
 *     chamada de margem para MLB dentro de um agrupador ainda fechado).
 *     Reabrir uma família já conhecida, ou repintar uma linha depois de
 *     editar o estoque, lê do cache — não refaz chamada nenhuma;
 *   · margem NUNCA aparece na linha do agrupador (só existe por MLB, sem
 *     exceção para soma nem média — margem enganosa é pior que ausente, e
 *     nunca é buscada para um filho ainda oculto), e o texto de estado
 *     (quando não há número) é o vocabulário REAL do Motor de Margem —
 *     nunca um rótulo inventado nesta tela;
 *   · a soma de métricas 7d sobrevive a colapsar o painel — ela não depende
 *     de o painel estar visível, só de o cache já conhecer todos os filhos.
 */
"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { URL } = require("url");

const PORTAL_DIR = __dirname;
const PROD_HOST = "venforce-server.onrender.com";

const N97 = { id: 87, nome: "N97 Comercial", slug: "n97", ativo: true, temGrant: true, grantStatus: "conectado", temBase: true, setupScore: 100, statusOperacional: "pronto", ultimaSincronizacao: null, pendencias: [] };
const N97_CONTAS = [
  { id: 42, cliente_id: 87, marketplace: "meli", nome: "Loja A", externalAccountLabel: "lojaa", ativo: true, grant: { token_status: "valid" }, base: { base_id: 9, nome: "Custo" } },
  { id: 43, cliente_id: 87, marketplace: "meli", nome: "Loja B", externalAccountLabel: "lojab", ativo: true, grant: { token_status: "valid" }, base: { base_id: 9, nome: "Custo" } },
];
const ME_CONTEXT = {
  ok: true,
  user: { id: 12, nome: "Pedro Gomes", email: null, role: "user" },
  squads: [], squadPrincipalId: null,
  clientes: [{ id: 87, slug: "n97", nome: "N97 Comercial", squadId: null, responsavelDireto: false, contasAtivas: 2 }],
  portfolio: { totalClientes: 1 },
  permissoes: { podeAdministrar: false },
};

// Capas. Quem escolhe é o backend (a lista devolve cover.thumbnail); o front
// só desenha. Os endereços abaixo são distintos de propósito: é a diferença
// entre eles que denuncia uma capa escolhida no lugar errado.
const CAPA_FAM1 = "https://http2.mlstatic.com/capa-fam1.jpg";
const CAPA_FAM1_BUSCA = "https://http2.mlstatic.com/capa-fam1-azul.jpg";
const CAPA_LOJA_B = "https://http2.mlstatic.com/capa-lojab.jpg";
const IMAGEM_DO_PRIMEIRO_ITEM = "https://http2.mlstatic.com/item-a1.jpg";
const IMAGEM_DO_ITEM_DA_FAM2 = "https://http2.mlstatic.com/item-b9.jpg";

// FAM-1 é o exemplo canônico do pedido, com a armadilha embutida:
//
//   MLBU-100 "Azul P"  estoque 100  ->  MLB-A1 e MLB-A2   (DOIS anúncios)
//   MLBU-200 "Azul M"  estoque 100  ->  MLB-A3
//   MLBU-300 "Azul G"  estoque 100  ->  MLB-A4
//
// Estoque correto = 300 (soma por MLBU). Somar por MLB daria 400. O caso de
// um MLBU com 2 MLBs está confirmado em produção (clientes 32 e 35).
//
// A capa de FAM-1 aponta de propósito para o SEGUNDO user product: a régua
// ingênua ("primeira imagem do primeiro item") escolheria a do MLBU-100.
const ESTOQUE_FAM1 = 300;
const LINHAS_CONTA_42 = [
  {
    tipo: "familia", key: "fam:FAM-1", family_id: "FAM-1",
    family_name: "Camiseta Dry Fit Masculina", titulo: "Camiseta Dry Fit Masculina",
    total_user_products: 3, total_itens: 4,
    estoque_total: ESTOQUE_FAM1, vendidos_total: 31,
    preco_min: 89.9, preco_max: 129.9, moeda: "BRL", score_min: 40,
    // Promoção só no anúncio do mínimo: o máximo NÃO pode herdar este cheio.
    preco_min_original: 109.9, preco_max_original: null,
    status_contagem: { ativos: 3, pausados: 1, encerrados: 0 },
    cover: { thumbnail: CAPA_FAM1, user_product_id: "MLBU-200" },
  },
  // Agrupador sem capa: o backend diz que nenhuma variação serve de capa, e o
  // front tem de respeitar isso mesmo tendo itens com imagem à mão.
  {
    tipo: "familia", key: "fam:FAM-2", family_id: "FAM-2",
    family_name: "Caneca Térmica 500ml", titulo: "Caneca Térmica 500ml",
    total_user_products: 1, total_itens: 1,
    estoque_total: 12, vendidos_total: 0,
    preco_min: 39.9, preco_max: 39.9, moeda: "BRL", score_min: 80,
    // Snapshot SEM promoção de propósito: a promoção do MLB-B9 só existe no
    // sale_price (PRECOS_AO_VIVO) — o caso real em que a família não riscava.
    preco_min_original: null, preco_max_original: null,
    status_contagem: { ativos: 1, pausados: 0, encerrados: 0 },
    cover: { thumbnail: null, user_product_id: "MLBU-300" },
  },
  // Anúncio SEM agrupamento, na MESMA lista. Antes ele morava na outra aba.
  //
  // variations_count: 24 espelha o caso real da auditoria (MLB2652739620,
  // tênis com 24 variações reais de Cor x Tamanho no Mercado Livre, mas
  // family_id/user_product_id nulos — modelo legado, nunca migrado ao User
  // Products). É o caso que motivou este campo: sem ele, esta linha seria
  // indistinguível de um SKU único de verdade.
  {
    tipo: "item", key: "item:MLB-SEMUP", item_id: "MLB-SEMUP", family_id: null,
    titulo: "Anúncio legado sem agrupamento", sku: null,
    // preco_original só vem preenchido quando há promoção ativa no Mercado
    // Livre (mesma convenção do cabeçalho do modal) — usado pra provar que a
    // lista risca o preço cheio em cima do vigente (ver celulaPrecoHtml).
    preco: 49.9, preco_original: 69.9, moeda: "BRL", estoque: 3, vendidos: 1, status: "active",
    permalink: null, thumbnail: null, pictures_count: 1, is_full: false,
    catalog_listing: false, family_name: null, variations_count: 24,
    // No modelo legado (item_id -> variations[]) não há MLBU por variação —
    // o tipo comercial é do ANÚNCIO inteiro, então entra aqui, no card
    // principal (ver condicaoComercial/rowAnuncioHtml).
    listing_type_id: "gold_special",
    score_venforce: 40, revisado: false,
    total_itens: 1, total_user_products: 0, estoque_total: 3, vendidos_total: 1,
    cover: { thumbnail: null, user_product_id: null },
    // Margem projetada — fonte ÚNICA da célula (ver testes 29/30).
    margemProjetadaPercent: 25, margemProjetadaProfit: 12.5, margemProjetadaComputable: true,
    margemProjetadaStatus: "HEALTHY", margemProjetadaCalculadaEm: "2026-09-20T10:00:00Z", margemProjetadaOrigemJob: "manual_cli",
  },
  // Item avulso SEM variações no ML (variations_count 0/ausente) — controle
  // negativo do 7b: sem isto, um teste que só olhasse MLB-SEMUP não provaria
  // que a ausência do campo é o que desliga o chevron/painel.
  {
    tipo: "item", key: "item:MLB-SEMVAR", item_id: "MLB-SEMVAR", family_id: null,
    titulo: "Anúncio simples, sem variações no ML", sku: "SKU-SEMVAR",
    preco: 29.9, preco_original: null, moeda: "BRL", estoque: 8, vendidos: 0, status: "active",
    permalink: null, thumbnail: null, pictures_count: 3, is_full: false,
    catalog_listing: false, family_name: null, variations_count: 0,
    score_venforce: 55, revisado: false,
    total_itens: 1, total_user_products: 0, estoque_total: 8, vendidos_total: 0,
    cover: { thumbnail: null, user_product_id: null },
  },
];
// As variações REAIS do modelo legado de MLB-SEMUP (GET .../variacoes-legado),
// espelhando o payload que documentacao_api_meli/variacoes.md documenta para
// GET /items/{id}/variations — 2 das 24 "variações no ML" do fixture acima.
// image_url já reflete o RESULTADO do relacionamento picture_ids ->
// item.pictures que o backend real resolve (meliVariacoesLegadoService —
// coberto pela suíte Node); este mock só simula o resultado já pronto. As
// duas variações compartilharem a mesma URL (fallback pra capa do item,
// já que 15092589431 não tem imagem própria) é o comportamento esperado, não
// um bug de dedupe.
const VARIACOES_LEGADO_MLB_SEMUP = [
  { id: 15092589430, attribute_combinations: [{ id: "COLOR", name: "Color", value_id: "52005", value_name: "Preto" }, { id: "SIZE", name: "Talla", value_id: "9", value_name: "34 BR" }], price: 49.9, available_quantity: 2, sold_quantity: 5, image_url: "https://http2.mlstatic.com/D_preto-O.jpg" },
  { id: 15092589431, attribute_combinations: [{ id: "COLOR", name: "Color", value_id: "52049", value_name: "Nude" }, { id: "SIZE", name: "Talla", value_id: "10", value_name: "35 BR" }], price: 49.9, available_quantity: 1, sold_quantity: 3, image_url: "https://http2.mlstatic.com/D_preto-O.jpg" },
];
// Espelha avaliarBloqueioEdicaoVariacaoLegado (server/services/meliAnuncios/
// meliVariacoesLegadoService.js) — este mock simula a RESPOSTA que o backend
// real já entrega pronta; nenhum teste de frontend decide sozinho o que
// inventory_id significa.
function bloqueioVariacaoLegadoMock(v) {
  if (v.inventory_id) {
    return {
      podeEditarEstoque: false,
      motivoBloqueio: "INVENTORY_ID",
      motivoBloqueioTexto: "O estoque desta variação é gerenciado externamente (inventory_id) — a edição manual não é permitida.",
    };
  }
  return { podeEditarEstoque: true, motivoBloqueio: null, motivoBloqueioTexto: null };
}
let chamadasVariacoesLegado = [];
// Gancho para um teste substituir a resposta do GET .../variacoes-legado sem
// mexer no fixture compartilhado por 7c/7d/7f/7h (que dependem de preco 49.9).
let variacoesLegadoHandler = null;
// Mesma lista com q="Azul": o backend troca a variação relevante, e a capa da
// tela tem de trocar junto.
const LINHAS_CONTA_42_BUSCA = [
  Object.assign({}, LINHAS_CONTA_42[0], {
    cover: { thumbnail: CAPA_FAM1_BUSCA, user_product_id: "MLBU-200" },
  }),
];
// Recorte de um card de KPI: só o que o filtro alcança.
const LINHAS_CONTA_42_FILTRO = [LINHAS_CONTA_42[2]];
const LINHAS_CONTA_43 = [
  {
    tipo: "familia", key: "fam:FAM-1", family_id: "FAM-1",
    family_name: "FAMÍLIA DA LOJA B", titulo: "FAMÍLIA DA LOJA B",
    total_user_products: 1, total_itens: 1,
    estoque_total: 5, vendidos_total: 0,
    preco_min: 10, preco_max: 10, moeda: "BRL", score_min: 50,
    status_contagem: { ativos: 1, pausados: 0, encerrados: 0 },
    cover: { thumbnail: CAPA_LOJA_B, user_product_id: "MLBU-900" },
  },
];

function item(id, titulo, up, extra) {
  return Object.assign({
    item_id: id, user_product_id: up, family_id: "FAM-1", titulo: titulo,
    status: "active", preco: 89.9, moeda: "BRL", estoque: 100, vendidos: 5, score_venforce: 62, sku: "SKU-" + id,
    thumbnail: null, permalink: "https://produto.mercadolivre.com.br/" + id,
    listing_type_id: "gold_special",
    // Mesmos campos que o card avulso (LINHAS_CONTA_42) já usa para montar
    // badges — default "sem badge nenhum", como o item comum da família.
    pictures_count: 5, is_full: false, revisado: false, catalog_listing: false,
    // Margem projetada — fonte ÚNICA da célula agora (ver
    // GET /familias/:familyId, anuncios-meli.js margemCelulaHtml). Default
    // "caminho feliz" (HEALTHY, 20%) — quem precisa de outro status
    // (LOSS/UNVALIDATED/sem snapshot) sobrescreve via `extra`.
    margemProjetadaPercent: 20, margemProjetadaProfit: 15, margemProjetadaComputable: true,
    margemProjetadaStatus: "HEALTHY", margemProjetadaCalculadaEm: "2026-09-20T10:00:00Z", margemProjetadaOrigemJob: "manual_cli",
  }, extra || {});
}

// Os títulos de FAM-1 estão na forma que o ML documenta para o modelo de User
// Products: título do item = family_name + os valores dos atributos que variam
// ("Apple iPhone 256GB" -> "Apple iPhone 256GB Rojo", preco-variacao.md). É
// dela que sai o nome amigável da variação ("Azul P"), e é por isso que o
// fixture tem de respeitá-la — com títulos fora dessa forma, o teste validaria
// só o caminho de fallback.
//
// FAM-2 é o contrário DE PROPÓSITO: "Caneca Térmica Inox 500ml" não começa por
// "Caneca Térmica 500ml". É o título legado/editado, em que não existe sufixo
// para extrair — e o nome da variação tem de ser o título inteiro, nunca um
// recorte adivinhado.
const NOME_FAM1 = "Camiseta Dry Fit Masculina";
const DETALHE_CONTA_42 = {
  "FAM-1": {
    family_id: "FAM-1", family_name: NOME_FAM1,
    user_products: [
      // MLB-A1 tem imagem PRÓPRIA, diferente da capa: se o front voltar a
      // deduzir a capa pelo primeiro item, é esta que apareceria na linha.
      // A ordem AQUI é a do backend (por item_id) e é o Premium que vem
      // primeiro: se a tela apenas repetir a ordem recebida, a leitura
      // Clássico -> Premium do ML não acontece.
      //
      // Os dois títulos DIVERGEM de propósito. Pelo ML eles seriam iguais
      // (title é campo sincronizado por User Product), então esta variação é o
      // snapshot desatualizado: quem nomeia a variação é o primeiro item da
      // ordem de exibição (o Clássico), e o irmão com título diferente tem de
      // mostrar o seu na própria linha em vez de deixá-lo invisível.
      { user_product_id: "MLBU-100", site_id: "MLB", domain_id: "MLB-T_SHIRTS", total_itens: 2,
        itens: [item("MLB-A1", NOME_FAM1 + " Azul P (12 parcelas)", "MLBU-100",
                  {
                    thumbnail: IMAGEM_DO_PRIMEIRO_ITEM, listing_type_id: "gold_pro",
                    // Os 4 badges de propósito, para provar que o card do MLB
                    // dentro da família monta os mesmos badges do card legado
                    // (ver "8d" mais abaixo).
                    pictures_count: 1, is_full: true, revisado: true, catalog_listing: true,
                    // Margem negativa (prejuízo) — ver teste "37".
                    margemProjetadaPercent: -5, margemProjetadaProfit: -10, margemProjetadaStatus: "LOSS",
                  }),
                item("MLB-A2", NOME_FAM1 + " Azul P", "MLBU-100",
                  {
                    listing_type_id: "gold_special",
                    // Sem margem computável (Base sem custo) — ver teste "36".
                    margemProjetadaPercent: null, margemProjetadaProfit: null, margemProjetadaComputable: false,
                    margemProjetadaStatus: "UNVALIDATED", margemProjetadaCalculadaEm: null,
                  })] },
      // As três formas de variação, de propósito: mista (acima), só Clássico
      // e só Premium. Nenhuma delas pode depender do padrão
      // Clássico + Premium para renderizar.
      { user_product_id: "MLBU-200", site_id: "MLB", domain_id: "MLB-T_SHIRTS", total_itens: 1,
        itens: [item("MLB-A3", NOME_FAM1 + " Azul M", "MLBU-200",
          { listing_type_id: "gold_special" })] },
      { user_product_id: "MLBU-300", site_id: "MLB", domain_id: "MLB-T_SHIRTS", total_itens: 1,
        // O G é o mais caro (129,90) — o mesmo máximo que a listagem traz
        // em preco_max: é o que dá à linha da família uma faixa de preço real
        // para mostrar depois que os filhos são conhecidos (ver "5").
        itens: [item("MLB-A4", NOME_FAM1 + " Azul G", "MLBU-300",
          { listing_type_id: "gold_pro", preco: 129.9 })] },
    ],
  },
  "FAM-2": {
    family_id: "FAM-2", family_name: "Caneca Térmica 500ml",
    user_products: [
      { user_product_id: "MLBU-300C", site_id: "MLB", domain_id: "MLB-MUGS", total_itens: 1,
        itens: [item("MLB-B9", "Caneca Térmica Inox 500ml", "MLBU-300C",
          {
            family_id: "FAM-2", estoque: 12, thumbnail: IMAGEM_DO_ITEM_DA_FAM2,
            // Sem snapshot (job de margem projetada nunca rodou pra este
            // item) — mesmo contrato de ausência que o backend devolve
            // (status null, nunca inventado) — ver teste "38".
            margemProjetadaPercent: null, margemProjetadaProfit: null, margemProjetadaComputable: false,
            margemProjetadaStatus: null, margemProjetadaCalculadaEm: null,
          })] },
    ],
  },
};
const DETALHE_CONTA_43 = {
  "FAM-1": {
    family_id: "FAM-1", family_name: "FAMÍLIA DA LOJA B",
    user_products: [
      { user_product_id: "MLBU-900", site_id: "MLB", domain_id: "MLB-OTHER", total_itens: 1,
        itens: [item("MLB-Z9", "Produto exclusivo da Loja B", "MLBU-900", { estoque: 5 })] },
    ],
  },
};

// ── interruptores do cenário ───────────────────────────────────────────────
let atrasoDetalheFamilia = {};   // family_id -> ms
const pedidos = [];
// Escritas de estoque que chegaram ao "servidor", e o gancho para forçar uma
// resposta específica (recusa do ML, por exemplo).
const escritasEstoque = [];
let estoqueHandler = null;

// Escritas de estoque de VARIAÇÃO LEGADA (PATCH .../variacoes-legado/:id/estoque)
// e o gancho para forçar uma resposta específica (recusa comum ou perda
// crítica de variação).
const escritasEstoqueVariacaoLegado = [];
let estoqueVariacaoLegadoHandler = null;

// GET /anuncios-meli/performance (métricas últ. 7 dias + margem — sempre
// DEPOIS do primeiro paint, nunca bloqueia). `chamadasPerformance` registra
// cada chamada com os item_id EXATOS que vieram na query string — é o que
// prova "zero chamada para item oculto". `atrasoPerformance` simula a janela
// em que a linha já está na tela mas a resposta ainda não chegou.
// `performanceHandler`, quando setado, substitui a resposta padrão inteira
// (para simular indisponibilidade de margem ou falha total).
let atrasoPerformance = 0;
let performanceHandler = null;
// GET /anuncios-meli/precos-ao-vivo — preço vigente + cheio só do sale_price.
// MLB-B9 (FAM-2) está em promoção AO VIVO, mas não no snapshot da listagem.
const PRECOS_AO_VIVO = { "MLB-B9": { precoAtual: 39.9, precoOriginal: 49.9 } };
const chamadasPrecosAoVivo = [];
const chamadasPerformance = [];

// GET /anuncios-meli/familias — `chamadasFamilias` registra page/ordenarPor
// de CADA chamada (prova que a paginação reenvia o mesmo critério global —
// ver testes 39d-h). `ordenarPorGlobalHandler`, quando setado, substitui a
// resposta padrão inteira sempre que a query trouxer um `ordenarPor` — todo
// critério de ORDENACAO_FILTROS é GLOBAL agora (faturamento_*/curvaAbc_*/
// unidades_*/margem_*, ver ORDENACOES_GLOBAIS em anuncios-meli.js). Margem
// tem uma particularidade: a ORDEM vem daqui, mas a CÉLULA continua pintando
// via GET /performance (chamada separada, sempre ativa) — ver testes 39a/39a2.
let chamadasFamilias = [];
let ordenarPorGlobalHandler = null; // (qs) => resposta completa de /anuncios-meli/familias
// Mesma ideia para a ordenação PADRÃO (sem ordenarPor) — testes 39a5+: a
// coluna Margem tem de vir preenchida sem depender de ordenar por margem.
let listagemPadraoHandler = null; // (qs) => resposta completa de /anuncios-meli/familias

// Views nulo em MLB-A1 (sem dado) e vendas=0 real em MLB-A2 (fato, não
// ausência de dado) são o par que prova a régua de "—" vs "0" vs NaN.
const METRICAS_FIXTURE = {
  "MLB-SEMUP": { views: 259, vendas: 3, conversao: 1.2 },
  "MLB-A1": { views: null, vendas: 0, conversao: null },
  "MLB-A2": { views: 100, vendas: 0, conversao: 0 },
};
// MLB-A2 fica UNVALIDATED (sem custo na Base) de propósito — é o caso sem
// número, só rótulo. MLB-A1 fica LOSS (prejuízo) — cor de risco. MLB-SEMUP
// fica HEALTHY — o caminho feliz. Todos "projected": Margem = Margem
// Projetada, somente, nesta tela — origem nunca é "realized" no contrato
// real (ver montarMapaMargem no controller).
const MARGEM_FIXTURE = {
  // precoOriginal confirma AO VIVO a mesma promoção que o snapshot
  // (preco_original: 69.9 no fixture da linha) já sinalizava — item usado
  // em vários testes como "o caminho feliz com promoção".
  "MLB-SEMUP": { origem: "projected", margin: 0.25, marginPercent: 25, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [], precoOriginal: 69.9 },
  "MLB-A1": { origem: "projected", margin: -0.05, marginPercent: -5, status: "LOSS", statusLabel: "Prejuízo", statusReasons: ["Margem negativa (-5.00%)."] },
  "MLB-A2": { origem: "projected", margin: null, marginPercent: null, status: "UNVALIDATED", statusLabel: "Não validado", statusReasons: ["Variáveis obrigatórias ausentes: custo."] },
};

const SEMENTE = `
  try {
    localStorage.setItem("vf-token", "lista-token");
    localStorage.setItem("vf-user", JSON.stringify({ id: 12, nome: "Pedro Gomes", role: "user" }));
    // Estoque e Score são colunas OPCIONAIS da tabela (engrenagem do topo,
    // desligadas por padrão): ligadas aqui para as verificações de estoque
    // editável e de score continuarem valendo.
    localStorage.setItem("venforce.anuncios.colunas.v1", JSON.stringify(["margem", "estoque", "score"]));
    sessionStorage.removeItem("vf-ctx");
  } catch (e) {}
`;

function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    const target = path.resolve(PORTAL_DIR, u.pathname.replace(/^\/+/, ""));
    if (!target.startsWith(path.resolve(PORTAL_DIR) + path.sep)) { res.writeHead(403).end("forbidden"); return; }
    fs.readFile(target, (err, contents) => {
      if (err) { res.writeHead(404).end("not found"); return; }
      const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
      res.writeHead(200, { "Content-Type": types[path.extname(target)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(contents);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitChrome(port) {
  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) return; } catch (_) { /* aguardando */ }
    await sleep(50);
  }
  throw new Error("Chrome DevTools não iniciou.");
}

class Cdp {
  constructor(url) { this.socket = new WebSocket(url); this.nextId = 1; this.pending = new Map(); this.onEvent = null; }
  async open() {
    await new Promise((resolve, reject) => {
      this.socket.addEventListener("open", resolve, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
    this.socket.addEventListener("message", (event) => {
      const m = JSON.parse(event.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
        return;
      }
      if (m.method && this.onEvent) this.onEvent(m.method, m.params);
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error((result.exceptionDetails.text || "Falha") + " " + String(result.exceptionDetails.exception && result.exceptionDetails.exception.description || "").slice(0, 200));
    return result.result.value;
  }
  close() { this.socket.close(); }
}

async function waitFor(cdp, expression, message) {
  for (let i = 0; i < 200; i++) {
    let ok = false;
    try { ok = await cdp.evaluate(`Boolean(${expression})`); } catch (_) { ok = false; }
    if (ok) return;
    await sleep(50);
  }
  throw new Error(message || `Timeout: ${expression}`);
}

// Mesma ideia de waitFor, mas para uma condição do lado do NODE (ex.:
// chamadasPerformance, que vive no interceptor — não no navegador).
async function waitForNode(fn, message) {
  for (let i = 0; i < 200; i++) {
    if (fn()) return;
    await sleep(50);
  }
  throw new Error(message || "Timeout (condição do lado do Node)");
}

function contar(padrao, desde) {
  return pedidos.slice(desde).filter((u) => padrao.test(u)).length;
}

let checks = 0;
async function check(name, fn) {
  checks += 1; try { await fn(); } catch (e) { console.log(`not ok ${checks} - ${name}: ${String(e && e.message).slice(0,400)}`); return; }
  console.log(`ok ${checks} - ${name}`);
}

async function clicar(cdp, seletor, mensagem) {
  const ok = await cdp.evaluate(`(function(){ var e = document.querySelector(${JSON.stringify(seletor)}); if(!e) return false; e.click(); return true; })()`);
  assert.ok(ok, mensagem || `não achei ${seletor} para clicar`);
}

// Ordenação no molde do Lucratto: clicar no cabeçalho da coluna. O primeiro
// clique vai na direção mais útil (maior primeiro); clicar de novo alterna.
async function ordenarPorColuna(cdp, base) {
  await clicar(cdp, `.am-listagem__head [data-ordenar="${base}"]`, `não achei o cabeçalho ordenável "${base}"`);
}

// Seletores da UI nova. O agrupador é uma linha .am-row como qualquer outra;
// o painel de expansão é o IRMÃO seguinte dela.
const linhaFam = (id) => `.am-row--grupo[data-familia=${JSON.stringify(id)}]`;
const painelFam = (id) => `${linhaFam(id)} + .am-grupo-painel`;

function wireInterception(cdp) {
  const excecoes = [];
  const respond = async (m, p) => {
    try { await cdp.send(m, p); } catch (err) { if (!/Invalid InterceptionId/.test(err.message || "")) throw err; }
  };
  cdp.onEvent = async (method, params) => {
    if (method === "Runtime.exceptionThrown") {
      excecoes.push(`${params?.exceptionDetails?.text || ""} ${params?.exceptionDetails?.exception?.description || ""}`.trim());
    }
    if (method !== "Fetch.requestPaused") return;
    const url = params.request.url;
    if (!url.includes(PROD_HOST)) { await respond("Fetch.continueRequest", { requestId: params.requestId }); return; }
    const cors = [
      { name: "access-control-allow-origin", value: "*" },
      { name: "access-control-allow-headers", value: "authorization,content-type" },
      { name: "access-control-allow-methods", value: "GET,POST,PATCH,OPTIONS" },
    ];
    if (params.request.method === "OPTIONS") { await respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 204, responseHeaders: cors }); return; }
    const corpo = (obj, code) => respond("Fetch.fulfillRequest", {
      requestId: params.requestId, responseCode: code || 200,
      responseHeaders: [...cors, { name: "content-type", value: "application/json" }],
      body: Buffer.from(JSON.stringify(obj)).toString("base64"),
    });

    const caminho = url.replace(`https://${PROD_HOST}`, "");
    pedidos.push(caminho);
    const conta = new URL(url).searchParams.get("clienteContaId") || "42";

    if (url.includes("/me/context")) { await corpo(ME_CONTEXT); return; }
    if (url.includes("/operacao/cliente-360/clientes")) { await corpo({ ok: true, clientes: [N97] }); return; }
    if (/\/clientes\/[^/?]+\/contas/.test(url)) { await corpo({ ok: true, cliente: N97, contas: N97_CONTAS }); return; }

    if (url.includes("/anuncios-meli/clientes")) {
      await corpo({ ok: true, clientes: [{ id: 87, nome: "N97 Comercial", slug: "n97", mlConectado: true, totalAnuncios: 5 }] });
      return;
    }
    if (url.includes("/anuncios-meli/resumo")) {
      await corpo({ ok: true, resumo: { total: 11, ativos: 9, pausados: 2, scoreBaixo: 3, semSku: 1, semCusto: 2, full: 2, ultimaSync: new Date().toISOString() } });
      return;
    }

    // IMPORTANTE: /familias/:familyId tem de ser casado ANTES do detalhe
    // genérico /anuncios-meli/:itemId — é o mesmo cuidado de ordem que a rota
    // do Express precisou ter no backend.
    const mDetalheFam = caminho.match(/^\/anuncios-meli\/familias\/([^/?]+)/);
    if (mDetalheFam) {
      const familyId = decodeURIComponent(mDetalheFam[1]);
      const atraso = atrasoDetalheFamilia[familyId];
      if (atraso) await sleep(atraso);
      const fonte = conta === "43" ? DETALHE_CONTA_43 : DETALHE_CONTA_42;
      const familia = fonte[familyId];
      if (!familia) { await corpo({ ok: false, motivo: "Família não encontrada." }, 404); return; }
      await corpo({ ok: true, cliente: { slug: "n97", nome: "N97 Comercial" }, familia });
      return;
    }

    // A LISTA — uma só, com linhas dos dois tipos.
    if (caminho.startsWith("/anuncios-meli/familias")) {
      const qs = new URL(url).searchParams;
      const termo = qs.get("q");
      const filtro = qs.get("filtro");
      const ordenarPor = qs.get("ordenarPor");
      chamadasFamilias.push({ page: qs.get("page"), ordenarPor });
      if (ordenarPorGlobalHandler && ordenarPor) { await corpo(ordenarPorGlobalHandler(qs)); return; }
      if (listagemPadraoHandler && !ordenarPor) { await corpo(listagemPadraoHandler(qs)); return; }
      let anuncios;
      if (conta === "43") anuncios = LINHAS_CONTA_43;
      else if (filtro) anuncios = LINHAS_CONTA_42_FILTRO;
      else if (termo) anuncios = LINHAS_CONTA_42_BUSCA;
      else anuncios = LINHAS_CONTA_42;
      await corpo({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        anuncios,
        paginacao: { page: 1, limit: 20, total: anuncios.length, totalPaginas: 1 },
      });
      return;
    }

    if (caminho.startsWith("/anuncios-meli/precos-ao-vivo")) {
      const ids = (new URL(url).searchParams.get("itemIds") || "").split(",").filter(Boolean);
      chamadasPrecosAoVivo.push(ids);
      const precos = {};
      ids.forEach((id) => { if (PRECOS_AO_VIVO[id]) precos[id] = PRECOS_AO_VIVO[id]; });
      await corpo({ ok: true, precos });
      return;
    }

    // GET /anuncios-meli/performance — precisa vir ANTES do detalhe genérico
    // /anuncios-meli/:itemId, senão "performance" seria lido como um itemId
    // (o mesmo cuidado de ordem que /familias/:familyId já tem acima).
    if (caminho.startsWith("/anuncios-meli/performance")) {
      const qs = new URL(url).searchParams;
      const idsPedidos = (qs.get("itemIds") || "").split(",").filter(Boolean);
      const familiasPedidas = (qs.get("familias") || "").split("|").filter(Boolean);
      // O front SEMPRE manda os dois flags de forma explícita (nunca omite):
      // é o que prova, do lado do teste, se uma chamada pediu só métricas
      // (pré-carregamento em background de agrupador ainda fechado) ou só
      // margem (expansão depois que o pré-carregamento já trouxe a métrica).
      const incluirMetricas = qs.get("incluirMetricas") !== "0";
      const incluirMargem = qs.get("incluirMargem") !== "0";
      const incluirFaturamento = qs.get("incluirFaturamento") === "1";
      const incluirUnidades = qs.get("incluirUnidades") === "1";
      const incluirCurvaAbc = qs.get("incluirCurvaAbc") === "1";
      chamadasPerformance.push({
        itemIds: idsPedidos, familias: familiasPedidas, conta,
        incluirMetricas, incluirMargem, incluirFaturamento, incluirUnidades, incluirCurvaAbc,
      });
      if (atrasoPerformance) await sleep(atrasoPerformance);
      if (performanceHandler) { await corpo(performanceHandler(idsPedidos, conta, familiasPedidas)); return; }

      const metricas7d = {};
      const margem = {};
      idsPedidos.forEach((id) => {
        if (incluirMetricas) metricas7d[id] = METRICAS_FIXTURE[id] || { views: 10, vendas: 1, conversao: 10 };
        if (incluirMargem) margem[id] = MARGEM_FIXTURE[id] || { origem: "projected", margin: 0.2, marginPercent: 20, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [] };
      });
      await corpo({
        ok: true, metricas7d, margem, margemIndisponivel: null,
        faturamento: null, unidadesVendidas: null, curvaAbc: null, margemPorFamilia: null,
      });
      return;
    }

    // PATCH /anuncios-meli/:itemId/variacoes-legado/:variationId/estoque —
    // escrita real de estoque de uma variação legada. Precisa vir ANTES do
    // GET .../variacoes-legado logo abaixo: o regex dele casaria este mesmo
    // caminho (é um prefixo dele) e devolveria a resposta de LEITURA para um
    // PATCH de ESCRITA.
    const mEstoqueVariacaoLegado = caminho.match(/^\/anuncios-meli\/([^/?]+)\/variacoes-legado\/([^/?]+)\/estoque/);
    if (mEstoqueVariacaoLegado) {
      const itemId = decodeURIComponent(mEstoqueVariacaoLegado[1]);
      const variationId = Number(decodeURIComponent(mEstoqueVariacaoLegado[2]));
      const enviado = JSON.parse(params.request.postData || "{}");
      escritasEstoqueVariacaoLegado.push({ itemId, variationId, corpo: enviado });
      if (estoqueVariacaoLegadoHandler) { await corpo(estoqueVariacaoLegadoHandler(itemId, variationId, enviado)); return; }

      const base = itemId === "MLB-SEMUP" ? VARIACOES_LEGADO_MLB_SEMUP : [];
      const atualizadas = base.map((v) =>
        v.id === variationId ? { ...v, available_quantity: Number(enviado.estoque) } : v
      );
      await corpo({
        ok: true,
        variacoes: atualizadas.map((v) => Object.assign({
          id: v.id,
          atributos: v.attribute_combinations.map((ac) => ({ nome: ac.name, valor: ac.value_name })),
          preco: v.price, estoque: v.available_quantity, vendidos: v.sold_quantity,
          image_url: v.image_url || null,
        }, bloqueioVariacaoLegadoMock(v))),
      });
      return;
    }

    // GET /anuncios-meli/:itemId/variacoes-legado — expansão do modelo LEGADO
    // (item_id -> variations[]). Precisa vir ANTES do detalhe genérico, mesmo
    // cuidado de /familias/:familyId e /performance acima.
    const mVariacoesLegado = caminho.match(/^\/anuncios-meli\/([^/?]+)\/variacoes-legado/);
    if (mVariacoesLegado) {
      const itemId = decodeURIComponent(mVariacoesLegado[1]);
      chamadasVariacoesLegado.push(itemId);
      const bruto = itemId === "MLB-SEMUP"
        ? (variacoesLegadoHandler ? variacoesLegadoHandler() : VARIACOES_LEGADO_MLB_SEMUP)
        : [];
      await corpo({ ok: true, variacoes: bruto.map((v) => Object.assign({
        id: v.id,
        atributos: v.attribute_combinations.map((ac) => ({ nome: ac.name, valor: ac.value_name })),
        preco: v.price, estoque: v.available_quantity, vendidos: v.sold_quantity,
        image_url: v.image_url || null,
      }, bloqueioVariacaoLegadoMock(v))) });
      return;
    }

    // PATCH /anuncios-meli/:itemId/estoque — a escrita de estoque.
    //
    // A resposta imita o backend real: devolve o valor CONFIRMADO (que pode
    // não ser o enviado) e `itens_sincronizados`, os outros MLBs do mesmo
    // user_product_id que o ML replica. A tela não pode deduzir essa lista —
    // ela vem daqui.
    const mEstoque = caminho.match(/^\/anuncios-meli\/([^/?]+)\/estoque/);
    if (mEstoque) {
      const itemId = decodeURIComponent(mEstoque[1]);
      const enviado = JSON.parse(params.request.postData || "{}");
      escritasEstoque.push({ itemId, corpo: enviado });
      if (estoqueHandler) { await corpo(estoqueHandler(itemId, enviado)); return; }

      const irmaos = [];
      let upDoItem = null;
      Object.keys(DETALHE_CONTA_42).forEach((fam) => {
        DETALHE_CONTA_42[fam].user_products.forEach((up) => {
          if (!up.itens.some((i) => i.item_id === itemId)) return;
          upDoItem = up.user_product_id;
          up.itens.forEach((i) => { if (i.item_id !== itemId) irmaos.push(i.item_id); });
        });
      });
      const quantidade = Number(enviado.estoque);
      await corpo({
        ok: true,
        estoque: quantidade,
        // available_quantity = 0 pausa o anúncio no ML (out_of_stock). O status
        // vem do servidor porque é o ML que o reporta.
        anuncio: {
          item_id: itemId,
          estoque: quantidade,
          status: quantidade === 0 ? "paused" : "active",
          sub_status: quantidade === 0 ? "out_of_stock" : null,
        },
        itens_sincronizados: irmaos,
        user_product_id: upDoItem,
      });
      return;
    }

    const mDetalhe = caminho.match(/^\/anuncios-meli\/([^/?]+)(\?|$)/);
    if (mDetalhe && mDetalhe[1] !== "") {
      const itemId = mDetalhe[1];
      await corpo({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        anuncio: {
          item_id: itemId, titulo: "Camiseta Dry Fit Azul P", sku: "SKU-" + itemId,
          marca: "DryCo", modelo: "DF1", preco: 89.9, moeda: "BRL", estoque: 100, vendidos: 30,
          status: "active", listing_type_id: "gold_special", category_id: "MLB1055",
          permalink: "https://produto.mercadolivre.com.br/" + itemId, thumbnail: null,
          pictures_count: 2, pictures_json: [], attributes_json: [], is_full: false,
          health: 0.8, score_venforce: 70, revisado: false, cliente_conta_id: Number(conta),
          last_synced_at: new Date().toISOString(), catalog_listing: false, family_name: null,
        },
        descricao: "Descrição de teste.", descricaoEstado: "ok", descricaoErro: null,
        categoriaNome: "Camisetas",
      });
      return;
    }

    // A listagem PLANA (GET /anuncios-meli?…) não deve mais ser chamada por
    // esta tela: ela era a segunda lista. Continua respondida para o caso de
    // alguém a chamar — e a verificação 2 falha se isso acontecer.
    if (url.includes("/anuncios-meli")) {
      await corpo({ ok: true, anuncios: [], paginacao: { page: 1, limit: 24, total: 0, totalPaginas: 1 } });
      return;
    }

    await respond("Fetch.failRequest", { requestId: params.requestId, errorReason: "ConnectionRefused" });
  };
  return excecoes;
}

async function run() {
  const server = await startServer();
  const porta = server.address().port;
  const debugPort = 23000 + Math.floor(Math.random() * 900);
  const chrome = childProcess.spawn("google-chrome", [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--window-size=1440,900",
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=/tmp/vf-lista-${process.pid}`, "about:blank",
  ], { stdio: "ignore" });

  let cdp;
  try {
    await waitChrome(debugPort);
    const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: SEMENTE });
    const excecoes = wireInterception(cdp);
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        window.__erros = [];
        addEventListener("error", function (e) {
          window.__erros.push(String(e.message) + " @ " + e.filename + ":" + e.lineno);
        });
        addEventListener("unhandledrejection", function (e) {
          window.__erros.push("rejeição: " + String((e.reason && e.reason.stack) || e.reason));
        });
      `,
    });

    pedidos.length = 0;
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/anuncios-meli.html?cliente=n97&conta=42` });
    await waitFor(cdp, "document.querySelector('.vf-shell__sidebar')", "Shell V3 não montou");
    await waitFor(cdp, "document.getElementById('vf-shell-main').hidden === false", "gating de conta não liberou a tela");

    /* ── 1 a 3: existe UMA lista ─────────────────────────────────────────── */

    await check("1 — uma lista só: agrupadores e anúncios individuais são linhas irmãs", async () => {
      await waitFor(cdp, "document.querySelector('.am-listagem .am-row')", "a lista não renderizou");
      const estado = await cdp.evaluate(`(function(){
        var listas = document.querySelectorAll('.am-listagem');
        var linhas = Array.from(document.querySelectorAll('.am-listagem > .am-row'));
        return {
          listas: listas.length,
          linhas: linhas.length,
          grupos: linhas.filter(function(r){ return r.classList.contains('am-row--grupo'); }).length,
          itens: linhas.filter(function(r){ return r.hasAttribute('data-item'); }).length,
          // tudo dentro da MESMA tabela: nenhuma linha em outro container
          todasNaMesmaLista: linhas.every(function(r){ return r.parentElement === listas[0]; }),
          // os artefatos das duas abas não podem existir nem escondidos
          seletorDeModo: document.getElementById('am-modo'),
          containerDeFamilias: document.getElementById('am-familias-container'),
          arvore: document.querySelectorAll('.am-arvore, .am-familia').length,
          // UMA paginação, contando GRUPOS: são 4 linhas para 7 anúncios reais
          // (4 em FAM-1, 1 em FAM-2, 2 sem agrupador — um deles com variações
          // legadas, ver MLB-SEMUP/MLB-SEMVAR).
          paginacoes: document.querySelectorAll('.am-paginacao').length,
          contagem: (document.querySelector('.am-paginacao .vf-pagination__info') || {}).textContent,
        }; })()`);
      assert.strictEqual(estado.listas, 1, "existe mais de uma tabela na tela");
      assert.strictEqual(estado.linhas, 4, "4 linhas: 2 agrupadores + 2 anúncios individuais");
      assert.strictEqual(estado.grupos, 2);
      assert.strictEqual(estado.itens, 2);
      assert.strictEqual(estado.todasNaMesmaLista, true);
      assert.strictEqual(estado.seletorDeModo, null, "o seletor de aba continua no DOM");
      assert.strictEqual(estado.containerDeFamilias, null, "o segundo container continua no DOM");
      assert.strictEqual(estado.arvore, 0, "a árvore separada continua sendo montada");
      assert.strictEqual(estado.paginacoes, 1, "voltou a existir mais de uma paginação");
      assert.ok(/\b4\b/.test(estado.contagem || "") && !/\b7\b/.test(estado.contagem || ""),
        `a paginação precisa contar grupos (4), não anúncios (7): "${estado.contagem}"`);
    });

    await check("2 — a tela não chama mais a listagem plana (não existe segunda lista)", async () => {
      const planas = pedidos.filter((u) => /^\/anuncios-meli\?/.test(u));
      assert.deepStrictEqual(planas, [], `a tela pediu a listagem plana: ${JSON.stringify(planas)}`);
      const listas = pedidos.filter((u) => /^\/anuncios-meli\/familias\?/.test(u));
      assert.strictEqual(listas.length, 1, `a lista foi pedida ${listas.length}x no boot: ${JSON.stringify(listas)}`);
    });

    await check("3 — o agrupador e o anúncio individual dividem a mesma grade de colunas", async () => {
      const cols = await cdp.evaluate(`(function(){
        var g = document.querySelector('.am-row--grupo');
        var i = document.querySelector('.am-row[data-item]');
        var cs = function(e){ return getComputedStyle(e).gridTemplateColumns; };
        return { grupo: cs(g), item: cs(i) }; })()`);
      assert.strictEqual(cols.grupo, cols.item,
        `as duas formas de linha têm grades diferentes: ${cols.grupo} vs ${cols.item}`);
    });

    // A tabela no molde do Lucratto 360: toda célula é um .am-c--<coluna> e
    // as três formas de linha (cabeçalho, agrupador, anúncio) usam a MESMA
    // lista de colunas — é o que mantém a expansão alinhada.
    const COLUNAS_ESPERADAS = ["sel", "anuncio", "id", "status", "tipo", "canal", "preco",
      "vendidos", "faturamento", "lucro", "margem", "estoque", "score", "criado", "acoes"];
    const colunasDe = (sel) => `Array.from(document.querySelector(${JSON.stringify(sel)}).children)
      .filter(function(c){ return c.classList.contains('am-c'); })
      .map(function(c){ var m = /am-c--([a-z]+)/.exec(c.className); return m ? m[1] : null; })`;
    const celula = (linha, col) => `${linha} > .am-c--${col}`;

    await check("3b — cabeçalho, agrupador e anúncio têm as MESMAS colunas, na ordem do Lucratto (Estoque e Score ligados na engrenagem)", async () => {
      const r = await cdp.evaluate(`({
        cab: ${colunasDe(".am-listagem__head")},
        grupo: ${colunasDe(linhaFam("FAM-1"))},
        item: ${colunasDe('.am-row[data-item="MLB-SEMUP"]')},
        rotulos: Array.from(document.querySelectorAll('.am-listagem__head > .am-c')).map(function(c){ return c.textContent.trim(); }),
      })`);
      assert.deepStrictEqual(r.cab, COLUNAS_ESPERADAS, `colunas do cabeçalho: ${JSON.stringify(r.cab)}`);
      assert.deepStrictEqual(r.grupo, COLUNAS_ESPERADAS, "a linha do agrupador não tem as colunas do cabeçalho");
      assert.deepStrictEqual(r.item, COLUNAS_ESPERADAS, "a linha do anúncio não tem as colunas do cabeçalho");
      ["Anúncio", "ID do anúncio", "Status", "Tipo", "Canal", "Preço", "Vendidos", "Faturamento", "Lucro",
        "Margem atual", "Estoque", "Score", "Criado em"].forEach((rot) =>
        assert.ok(r.rotulos.includes(rot), `faltou o rótulo "${rot}" no cabeçalho: ${JSON.stringify(r.rotulos)}`));
      assert.ok(!r.rotulos.some((t) => /Métricas|7 dias/i.test(t)),
        `a coluna de métricas dos últimos 7 dias saiu da lista: ${JSON.stringify(r.rotulos)}`);
    });

    /* ── 4: a soma de estoque ───────────────────────────────────────────── */

    await check("4 — o agrupador mostra a soma do estoque dos MLBUs (300, não 400)", async () => {
      const cel = await cdp.evaluate(`(function(){
        var c = document.querySelector('${celula(linhaFam("FAM-1"), "estoque")} .am-num');
        return { estoque: c.textContent.trim(), titulo: c.getAttribute('title') || '',
                 individual: document.querySelector('${celula('.am-row[data-item="MLB-SEMUP"]', "estoque")}').textContent.trim() }; })()`);
      assert.strictEqual(cel.estoque, ESTOQUE_FAM1 + " un",
        "a coluna de estoque do agrupador não é a soma que a API devolveu");
      assert.ok(/varia/i.test(cel.titulo), `o estoque somado precisa se explicar: "${cel.titulo}"`);
      assert.strictEqual(cel.individual, "3", "o anúncio individual precisa manter o próprio estoque");
    });

    await check("5 — o agrupador resume os anúncios e mostra o preço médio com a faixa (mín–máx) dos filhos", async () => {
      // O detalhe da família é lido em background (ver "6"); com os filhos
      // conhecidos o preço vira a média, e a faixa fica na dica.
      await waitFor(cdp, `(function(){
        var m = document.querySelector('${celula(linhaFam("FAM-1"), "preco")} .am-preco__media');
        return m && /média de 4 anúncios/.test(m.getAttribute('data-dica') || ''); })()`,
        "o preço do agrupador não virou a média dos filhos");
      const r = await cdp.evaluate(`(function(){
        var l = document.querySelector('${linhaFam("FAM-1")}');
        var m = l.querySelector('.am-c--preco .am-preco__media');
        return {
          titulo: l.querySelector('.am-c--anuncio .am-anuncio__titulo').textContent.trim(),
          resumo: l.querySelector('.am-c--anuncio small').textContent.trim(),
          media: m.textContent.trim(), dica: m.getAttribute('data-dica'), aria: m.getAttribute('aria-label'),
        }; })()`);
      assert.strictEqual(r.titulo, NOME_FAM1);
      assert.strictEqual(r.resumo, "4 anúncios · família #FAM-1", `resumo do agrupador: ${JSON.stringify(r.resumo)}`);
      assert.strictEqual(r.media, "≈ R$ 99,90", "média de 89,90 + 89,90 + 89,90 + 129,90");
      assert.strictEqual(r.dica, "De R$ 89,90 a R$ 129,90 · média de 4 anúncios", "a faixa mín–máx vai na dica");
      assert.ok(/^Preço médio R\$ 99,90\. De R\$ 89,90 a R\$ 129,90/.test(r.aria || ""), `leitor de tela: ${r.aria}`);
    });

    await check("5b — promoção na família vira a etiqueta do Lucratto (preço cheio na dica, sem riscado), já com o agrupador FECHADO", async () => {
      // FAM-2 não tem promoção no snapshot — ela só existe no preço AO VIVO do
      // filho (GET /precos-ao-vivo), e tem de aparecer SEM expandir a família.
      await waitFor(cdp, `!!document.querySelector('${celula(linhaFam("FAM-2"), "preco")} .am-promo')`,
        "a família com promoção só no sale_price não ganhou a etiqueta de promoção antes de expandir");
      assert.ok(chamadasPrecosAoVivo.some((ids) => ids.includes("MLB-B9")), "o preço ao vivo do filho foi pedido");
      assert.ok(!chamadasPerformance.some((c) => c.incluirMargem && c.itemIds.includes("MLB-B9")),
        "a etiqueta não pode depender do Motor de Margem (só roda ao expandir)");
      assert.strictEqual(await cdp.evaluate(`document.querySelector('${linhaFam("FAM-2")}').getAttribute('aria-expanded')`), "false");
      const r = await cdp.evaluate(`(function(){
        var c = document.querySelector('${celula(linhaFam("FAM-2"), "preco")}');
        var p = c.querySelector('.am-promo');
        return { valor: c.querySelector('.am-num').textContent.trim(), dica: p.getAttribute('data-dica'),
                 aria: p.getAttribute('aria-label'), tabindex: p.getAttribute('tabindex'),
                 riscado: Boolean(c.querySelector('.am-preco-original, .am-row__preco-original, s, del')) }; })()`);
      assert.strictEqual(r.valor, "R$ 39,90", "o valor da célula é o vigente");
      assert.strictEqual(r.dica, "De R$ 49,90 · 20% de desconto", "o preço cheio e o desconto vão na dica da etiqueta");
      assert.strictEqual(r.aria, "Em promoção. De R$ 49,90 · 20% de desconto");
      assert.strictEqual(r.tabindex, "0", "a etiqueta recebe foco (a dica também abre pelo teclado)");
      assert.strictEqual(r.riscado, false, "no molde do Lucratto o cheio não aparece riscado na célula");

      // A dica escura aparece ao passar o mouse e some ao sair.
      const dica = await cdp.evaluate(`(function(){
        var p = document.querySelector('${celula(linhaFam("FAM-2"), "preco")} .am-promo');
        p.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        var d = document.getElementById('am-dica');
        var lida = d ? { texto: d.textContent, role: d.getAttribute('role') } : null;
        p.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
        return { lida: lida, sumiu: !document.getElementById('am-dica') }; })()`);
      assert.deepStrictEqual(dica.lida, { texto: "De R$ 49,90 · 20% de desconto", role: "tooltip" });
      assert.strictEqual(dica.sumiu, true, "a dica precisa sumir quando o mouse sai");
    });

    /* ── 6 e 7: nada abre sozinho; só o agrupador expande ───────────────── */

    await check("6 — nenhum PAINEL abre sozinho, mas o detalhe de cada agrupador é pré-carregado em background", async () => {
      // O pré-carregamento (para somar métricas 7d na linha-mãe) busca o
      // detalhe de CADA agrupador visível — 1 chamada por família, sem
      // clique nenhum. É o oposto do que esta verificação testava antes: a
      // ausência de chamada virou a REGRA NOVA (exatamente 1 por família).
      await waitForNode(() => contar(/\/familias\/FAM-1/, 0) >= 1 && contar(/\/familias\/FAM-2/, 0) >= 1,
        "o pré-carregamento em background não buscou o detalhe dos dois agrupadores");

      const abertas = await cdp.evaluate("document.querySelectorAll('.am-row--grupo[aria-expanded=\"true\"]').length");
      assert.strictEqual(abertas, 0, "algum agrupador já veio expandido");
      const mlbs = await cdp.evaluate("document.querySelectorAll('.am-mlb').length");
      assert.strictEqual(mlbs, 0, "o pré-carregamento não pode pintar o painel — só busca dado em background");
      assert.strictEqual(contar(/\/familias\/FAM-1/, 0), 1, "o pré-carregamento não pode gastar mais de 1 chamada por família");
      assert.strictEqual(contar(/\/familias\/FAM-2/, 0), 1);
    });

    await check("7 — um anúncio SEM variações no ML não tem toggle nem painel", async () => {
      const estado = await cdp.evaluate(`(function(){
        var r = document.querySelector('.am-row[data-item="MLB-SEMVAR"]');
        var prox = r.nextElementSibling;
        return {
          temToggle: Boolean(r.querySelector('.am-row__variacoes-toggle')),
          proxEhPainel: Boolean(prox && prox.classList.contains('am-grupo-painel')),
        }; })()`);
      assert.strictEqual(estado.temToggle, false, "anúncio sem variações não pode ganhar botão de expandir");
      assert.strictEqual(estado.proxEhPainel, false, "criou painel para uma linha sem nada dentro");
    });

    /* ── 7b: variações do modelo LEGADO (auditoria MLB2652739620) ───────── */

    await check("7b — anúncio legado com variations_count > 0 ganha o chevron de expandir na célula Anúncio (sem badges)", async () => {
      const estado = await cdp.evaluate(`(function(){
        var r = document.querySelector('.am-row[data-item="MLB-SEMUP"]');
        var toggle = r.querySelector('.am-c--anuncio .am-anuncio > .am-row__variacoes-toggle');
        return {
          temToggle: Boolean(toggle),
          ehChevron: Boolean(toggle && toggle.classList.contains('am-expandir')),
          aria: toggle && toggle.getAttribute('aria-expanded'),
          rotulo: toggle && toggle.getAttribute('aria-label'),
          controla: toggle && toggle.getAttribute('aria-controls'),
          painelId: r.nextElementSibling && r.nextElementSibling.id,
          badges: document.querySelectorAll('.am-row__badges, .am-mlb__badges').length,
        }; })()`);
      assert.strictEqual(estado.temToggle, true, "variations_count > 0 precisa ganhar um botão de expandir");
      assert.strictEqual(estado.ehChevron, true, "o botão é o mesmo chevron do agrupador (.am-expandir)");
      assert.strictEqual(estado.aria, "false", "começa fechado");
      assert.ok(/24 variações/.test(estado.rotulo || ""), `o rótulo acessível diz quantas variações há: ${estado.rotulo}`);
      assert.strictEqual(estado.controla, estado.painelId, "o botão aponta para o painel irmão da linha");
      assert.strictEqual(estado.badges, 0, "a fileira de badges saiu da lista (molde do Lucratto)");
    });

    await check("7b2 — anúncio legado mostra o tipo (Clássico/Premium) na linha de apoio do anúncio", async () => {
      const texto = await cdp.evaluate(`document.querySelector('${celula('.am-row[data-item="MLB-SEMUP"]', "anuncio")} small').textContent.trim()`);
      assert.strictEqual(texto, "Clássico",
        `listing_type_id "gold_special" precisa virar "Clássico" na linha do anúncio: ${JSON.stringify(texto)}`);
    });

    await check("7c — clicar no toggle expande as variações DIRETO abaixo da linha do item (sem UP/família fake)", async () => {
      chamadasVariacoesLegado = [];
      await clicar(cdp, '.am-row[data-item="MLB-SEMUP"] .am-row__variacoes-toggle');
      await waitFor(cdp, `document.querySelector('.am-row[data-item="MLB-SEMUP"] + .am-grupo-painel .am-mlb--variacao-legado')`,
        "o painel de variações legadas não carregou");

      const estado = await cdp.evaluate(`(function(){
        var r = document.querySelector('.am-row[data-item="MLB-SEMUP"]');
        var toggle = r.querySelector('.am-row__variacoes-toggle');
        var painel = r.nextElementSibling;
        var linhas = Array.from(painel.querySelectorAll('.am-mlb--variacao-legado'));
        return {
          toggleAriaExpanded: toggle.getAttribute('aria-expanded'),
          painelEscondido: painel.hidden,
          totalLinhas: linhas.length,
          primeira: linhas[0].innerText,
          temAgrupadorFake: Boolean(painel.querySelector('.am-row--grupo, .am-variacao')),
          thumbSrcs: linhas.map(function (l) {
            var img = l.querySelector('.am-foto--variacao img');
            return img ? img.getAttribute('src') : null;
          }),
          temPromo: Boolean(linhas[0].querySelector('.am-mlb__preco--promo')),
          temCondNaVariacao: Boolean(linhas[0].querySelector('.am-mlb__cond')),
        }; })()`);
      assert.strictEqual(estado.toggleAriaExpanded, "true");
      assert.strictEqual(estado.painelEscondido, false);
      assert.strictEqual(estado.totalLinhas, 2, "o fixture devolveu 2 variações");
      assert.ok(/Preto/.test(estado.primeira) && /34 BR/.test(estado.primeira),
        `a variação precisa mostrar a combinação de atributos: ${JSON.stringify(estado.primeira)}`);
      assert.ok(/49,90/.test(estado.primeira), "a variação precisa mostrar o preço");
      assert.strictEqual(estado.temAgrupadorFake, false,
        "não pode existir nível de família/User Product entre o item e suas variações legadas");
      assert.strictEqual(estado.temPromo, false,
        "sem precoAtual ao vivo (fixture padrão de margem não traz), não pode aparecer o par cheio riscado/atual em destaque");
      assert.strictEqual(estado.temCondNaVariacao, false,
        "o tipo do anúncio (Clássico/Premium) é só do card principal — não pode repetir em cada linha expandida");
      assert.strictEqual(chamadasVariacoesLegado.length, 1, "exatamente 1 chamada ao expandir");
      assert.deepStrictEqual(chamadasVariacoesLegado, ["MLB-SEMUP"]);
      assert.deepStrictEqual(
        estado.thumbSrcs,
        ["https://http2.mlstatic.com/D_preto-O.jpg", "https://http2.mlstatic.com/D_preto-O.jpg"],
        "as duas variações mostram thumbnail — compartilhar a mesma URL (fallback pra capa do item) é esperado, não quebra a linha"
      );
    });

    await check("7d — reabrir (colapsar/expandir) o mesmo item NÃO refaz a chamada (cache)", async () => {
      await clicar(cdp, '.am-row[data-item="MLB-SEMUP"] .am-row__variacoes-toggle'); // fecha
      const escondidoAoFechar = await cdp.evaluate(`document.querySelector('.am-row[data-item="MLB-SEMUP"] + .am-grupo-painel').hidden`);
      assert.strictEqual(escondidoAoFechar, true, "fechar o toggle precisa esconder o painel");

      await clicar(cdp, '.am-row[data-item="MLB-SEMUP"] .am-row__variacoes-toggle'); // reabre
      const visivel = await cdp.evaluate(`!document.querySelector('.am-row[data-item="MLB-SEMUP"] + .am-grupo-painel').hidden`);
      assert.strictEqual(visivel, true);
      assert.strictEqual(chamadasVariacoesLegado.length, 1, "reabrir não pode gastar uma segunda chamada");
    });

    await check("7e — clicar no TÍTULO do item ainda abre o modal de detalhe (o toggle não tomou a linha inteira)", async () => {
      const antes = pedidos.length;
      await clicar(cdp, '.am-row[data-item="MLB-SEMUP"] .am-row__titulo');
      await waitFor(cdp, "document.getElementById('am-det-modal')",
        "clicar no título do item legado precisa continuar abrindo o modal");
      await waitFor(cdp, "document.getElementById('am-det-titulo')", "o modal não terminou de carregar");
      assert.strictEqual(contar(/^\/anuncios-meli\/MLB-SEMUP\?/, antes), 1, "o modal precisa buscar o detalhe do item");
      // Fecha o modal para não atrapalhar as próximas verificações.
      await clicar(cdp, '#am-det-modal [data-acao="fechar"]');
    });

    const celEstoqueVariacaoLegado = (variationId) =>
      `.am-row[data-item="MLB-SEMUP"] + .am-grupo-painel .am-mlb--variacao-legado[data-variacao="${variationId}"] .am-estoque`;

    await check("7f — editar o estoque de UMA variação legada: PATCH por variação, painel repintado com os dados frescos do backend", async () => {
      escritasEstoqueVariacaoLegado.length = 0;
      const antesGets = chamadasVariacoesLegado.length;

      await clicar(cdp, `${celEstoqueVariacaoLegado(15092589430)} .am-estoque__btn`);
      await waitFor(cdp, `document.querySelector('${celEstoqueVariacaoLegado(15092589430)} .am-estoque__input')`,
        "o campo de edição da variação não abriu");
      await cdp.evaluate(`(function(){
        var inp = document.querySelector('${celEstoqueVariacaoLegado(15092589430)} .am-estoque__input');
        inp.value = '9';
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`);
      await waitFor(cdp, `document.querySelector('${celEstoqueVariacaoLegado(15092589430)} .am-estoque__btn')`,
        "a variação não voltou ao estado de leitura após salvar");

      const estado = await cdp.evaluate(`(function(){
        var painel = document.querySelector('.am-row[data-item="MLB-SEMUP"] + .am-grupo-painel');
        var linhas = Array.from(painel.querySelectorAll('.am-mlb--variacao-legado'));
        return {
          totalLinhas: linhas.length,
          estoqueAlvo: document.querySelector('${celEstoqueVariacaoLegado(15092589430)} .am-estoque__btn').textContent.trim(),
          estoqueOutra: document.querySelector('${celEstoqueVariacaoLegado(15092589431)} .am-estoque__btn').textContent.trim(),
        }; })()`);

      assert.strictEqual(escritasEstoqueVariacaoLegado.length, 1, "esperava exatamente 1 PATCH");
      assert.strictEqual(escritasEstoqueVariacaoLegado[0].itemId, "MLB-SEMUP");
      assert.strictEqual(escritasEstoqueVariacaoLegado[0].variationId, 15092589430);
      assert.strictEqual(escritasEstoqueVariacaoLegado[0].corpo.estoque, 9);
      assert.strictEqual(estado.totalLinhas, 2, "o painel continua com as 2 variações depois de repintar");
      assert.strictEqual(estado.estoqueAlvo, "9", "a variação editada precisa refletir o valor confirmado pelo backend");
      assert.strictEqual(estado.estoqueOutra, "1", "a OUTRA variação não pode mudar — cada edição é por variação, sem propagação");
      assert.strictEqual(chamadasVariacoesLegado.length, antesGets,
        "sucesso não pode disparar um novo GET — o backend já devolveu as variações frescas na resposta do PATCH");
    });

    await check("7g — recusa comum do Mercado Livre: a variação volta ao valor anterior, sem sucesso silencioso", async () => {
      estoqueVariacaoLegadoHandler = () => ({ ok: false, codigo: "VARIACAO_GERENCIADA_EXTERNAMENTE", motivo: "Estoque gerenciado externamente." });

      await clicar(cdp, `${celEstoqueVariacaoLegado(15092589430)} .am-estoque__btn`);
      await waitFor(cdp, `document.querySelector('${celEstoqueVariacaoLegado(15092589430)} .am-estoque__input')`,
        "o campo de edição da variação não abriu");
      await cdp.evaluate(`(function(){
        var inp = document.querySelector('${celEstoqueVariacaoLegado(15092589430)} .am-estoque__input');
        inp.value = '77';
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`);
      await waitFor(cdp, "document.querySelector('.vf-toast.is-danger')", "a recusa do backend não virou aviso na tela");

      const estoqueAlvo = await cdp.evaluate(
        `document.querySelector('${celEstoqueVariacaoLegado(15092589430)} .am-estoque__btn').textContent.trim()`
      );
      assert.strictEqual(estoqueAlvo, "9", "recusa comum não pode alterar o valor exibido — continua o da verificação 7f");
      estoqueVariacaoLegadoHandler = null;
    });

    await check("7h — perda crítica de variação: nunca sucesso, o painel é recarregado do zero (cache descartado)", async () => {
      // O GET de recarregamento (.../variacoes-legado) não passa por este
      // handler — só o PATCH. Por isso não precisa "desarmar" nada depois: a
      // releitura forçada sempre cai no fixture padrão.
      estoqueVariacaoLegadoHandler = () => ({
        ok: false, codigo: "PERDA_DE_VARIACAO", critico: true,
        motivo: "Uma ou mais variações podem ter sido removidas. Confira no Mercado Livre.",
      });
      const antesGets = chamadasVariacoesLegado.length;

      await clicar(cdp, `${celEstoqueVariacaoLegado(15092589430)} .am-estoque__btn`);
      await waitFor(cdp, `document.querySelector('${celEstoqueVariacaoLegado(15092589430)} .am-estoque__input')`,
        "o campo de edição da variação não abriu");
      await cdp.evaluate(`(function(){
        var inp = document.querySelector('${celEstoqueVariacaoLegado(15092589430)} .am-estoque__input');
        inp.value = '3';
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`);
      await waitFor(cdp, "document.querySelector('.vf-toast.is-danger')", "a perda crítica não virou aviso na tela");

      // O aviso de erro já podia estar na tela desde o 7g e o painel já tinha
      // as 2 variações: espera a NOVA leitura acontecer de fato, sem corrida.
      const inicio = Date.now();
      while (chamadasVariacoesLegado.length <= antesGets && Date.now() - inicio < 5000) await new Promise((r) => setTimeout(r, 50));

      // A releitura forçada é assíncrona: espera o painel voltar a mostrar as
      // 2 variações (prova de que o GET de recarregamento completou).
      await waitFor(cdp, `(function(){
        var painel = document.querySelector('.am-row[data-item="MLB-SEMUP"] + .am-grupo-painel');
        return painel && painel.querySelectorAll('.am-mlb--variacao-legado').length === 2;
      })()`, "o painel não recarregou depois da perda crítica");

      assert.ok(chamadasVariacoesLegado.length > antesGets,
        "perda crítica precisa forçar uma NOVA leitura — o cache local não é mais confiável");
      estoqueVariacaoLegadoHandler = null;
    });

    await check("7i — variação sem image_url mantém o ícone de fallback, sem quebrar a irmã com imagem", async () => {
      // O 7h pode terminar com o PATCH/releitura ainda em voo (o aviso de erro
      // que ele espera já estava na tela desde o 7g): espera o painel voltar
      // ao estado de leitura antes de editar de novo.
      await waitFor(cdp, `document.querySelector('${celEstoqueVariacaoLegado(15092589430)} .am-estoque__btn')`,
        "o painel de variações não voltou ao estado de leitura depois do 7h");
      estoqueVariacaoLegadoHandler = () => ({
        ok: true,
        variacoes: [
          { id: 15092589430, atributos: [{ nome: "Color", valor: "Preto" }], preco: 49.9, estoque: 5, vendidos: 5, image_url: null },
          { id: 15092589431, atributos: [{ nome: "Color", valor: "Nude" }], preco: 49.9, estoque: 1, vendidos: 3, image_url: "https://http2.mlstatic.com/D_preto-O.jpg" },
        ],
      });

      await clicar(cdp, `${celEstoqueVariacaoLegado(15092589430)} .am-estoque__btn`);
      await waitFor(cdp, `document.querySelector('${celEstoqueVariacaoLegado(15092589430)} .am-estoque__input')`,
        "o campo de edição da variação não abriu");
      await cdp.evaluate(`(function(){
        var inp = document.querySelector('${celEstoqueVariacaoLegado(15092589430)} .am-estoque__input');
        inp.value = '5';
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`);
      await waitFor(cdp, `document.querySelector('${celEstoqueVariacaoLegado(15092589430)} .am-estoque__btn')`,
        "a variação não voltou ao estado de leitura após salvar");

      const estado = await cdp.evaluate(`(function(){
        var painel = document.querySelector('.am-row[data-item="MLB-SEMUP"] + .am-grupo-painel');
        var linhas = Array.from(painel.querySelectorAll('.am-mlb--variacao-legado'));
        return linhas.map(function (l) {
          var thumb = l.querySelector('.am-foto--variacao');
          return { temImg: Boolean(thumb.querySelector('img')), temSvg: Boolean(thumb.querySelector('svg')) };
        }); })()`);
      assert.strictEqual(estado[0].temImg, false, "sem image_url, a linha não pode renderizar <img>");
      assert.strictEqual(estado[0].temSvg, true, "sem image_url, cai no mesmo ícone de fallback já usado em anúncios sem foto");
      assert.strictEqual(estado[1].temImg, true, "a variação irmã com image_url continua mostrando a própria imagem");
      estoqueVariacaoLegadoHandler = null;
    });

    /* ── 8 a 10: expansão explícita, hierarquia e UP com 2 MLBs ─────────── */

    let antesExpandir = pedidos.length;
    await check("7j — a linha de variação LEGADA usa as mesmas colunas do cabeçalho (preço embaixo de Preço, estoque embaixo de Estoque)", async () => {
      const r = await cdp.evaluate(`(function(){
        var linha = document.querySelector('.am-row[data-item="MLB-SEMUP"] + .am-grupo-painel .am-mlb--variacao-legado');
        if (!linha) return null;
        var esq = function(el){ return el ? Math.round(el.getBoundingClientRect().left) : null; };
        return {
          colunas: Array.from(linha.children).filter(function(c){ return c.classList.contains('am-c'); }).length,
          filhos: linha.children.length,
          precoX: esq(linha.querySelector('.am-c--preco')),
          precoCabX: esq(document.querySelector('.am-listagem__head > .am-c--preco')),
          metricas7d: Boolean(linha.querySelector('.am-metricas7d')),
        }; })()`);
      assert.ok(r, "o painel de variações legadas do MLB-SEMUP não está aberto");
      assert.strictEqual(r.metricas7d, false, `a linha legada ainda desenha a célula de métricas 7d, coluna que saiu da lista: ${JSON.stringify(r)}`);
      assert.strictEqual(r.colunas, COLUNAS_ESPERADAS.length,
        `a linha de variação legada não usa as células .am-c do cabeçalho (${r.filhos} spans no layout antigo) — rowVariacaoLegadoHtml não foi migrado: ${JSON.stringify(r)}`);
      assert.ok(Math.abs(r.precoX - r.precoCabX) <= 1, `o preço da variação não cai embaixo de Preço: ${JSON.stringify(r)}`);
    });

    await check("8 — expandir o agrupador põe os MLBs direto abaixo dele, reaproveitando o pré-carregamento (0 requisição nova de detalhe)", async () => {
      await clicar(cdp, linhaFam("FAM-1"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")} .am-mlb')`, "o painel do agrupador não carregou");
      const estado = await cdp.evaluate(`(function(){
        var r = document.querySelector('${linhaFam("FAM-1")}');
        var p = r.nextElementSibling;
        return {
          expandido: r.getAttribute('aria-expanded'),
          painelVisivel: !p.hidden,
          variacoes: p.querySelectorAll('.am-variacao').length,
          mlbs: p.querySelectorAll('.am-mlb').length,
          // Os MLBs são filhos do bloco de variação, e o bloco é filho direto
          // do painel: dois níveis de caixa, nenhum nível de tela entre eles.
          mlbsForaDeVariacao: p.querySelectorAll('.am-mlb:not(.am-variacao .am-mlb)').length,
        }; })()`);
      assert.strictEqual(estado.expandido, "true");
      assert.strictEqual(estado.painelVisivel, true);
      assert.strictEqual(estado.variacoes, 3, "o agrupador tem 3 variações");
      assert.strictEqual(estado.mlbs, 4, "o agrupador tem 4 anúncios no total");
      assert.strictEqual(estado.mlbsForaDeVariacao, 0);
      // A família já tinha sido pré-carregada em background na verificação 6
      // — expandir de verdade não pode buscar o detalhe de novo.
      assert.strictEqual(contar(/\/familias\/FAM-1/, antesExpandir), 0,
        "expandir refez a chamada de detalhe que o pré-carregamento em background já tinha feito");
    });

    const geometria = (sel) => `Array.from(document.querySelector(${JSON.stringify(sel)}).children)
      .filter(function(c){ return c.classList.contains('am-c'); })
      .map(function(c){ var b = c.getBoundingClientRect(); var m = /am-c--([a-z]+)/.exec(c.className);
        return { col: m && m[1], esq: Math.round(b.left), dir: Math.round(b.right) }; })`;
    function alinhadas(base, outra, nome) {
      assert.deepStrictEqual(outra.map((c) => c.col), base.map((c) => c.col), `${nome}: as colunas não são as do cabeçalho`);
      base.forEach((c, i) => {
        assert.ok(Math.abs(outra[i].esq - c.esq) <= 1 && Math.abs(outra[i].dir - c.dir) <= 1,
          `${nome}: a coluna "${c.col}" não cai embaixo do cabeçalho (${outra[i].esq}–${outra[i].dir} vs ${c.esq}–${c.dir})`);
      });
    }

    await check("8b — a expansão é a continuação da tabela: cada coluna do MLB filho, do agrupador e do anúncio cai embaixo da do cabeçalho", async () => {
      const g = await cdp.evaluate(`({
        cab: ${geometria(".am-listagem__head")},
        item: ${geometria('.am-row[data-item="MLB-SEMUP"]')},
        grupo: ${geometria(linhaFam("FAM-1"))},
        filho: ${geometria('.am-mlb[data-item="MLB-A2"]')},
        grades: ['.am-listagem__head', '.am-row[data-item="MLB-SEMUP"]', ${JSON.stringify(linhaFam("FAM-1"))}, '.am-mlb[data-item="MLB-A2"]']
          .map(function(s){ return getComputedStyle(document.querySelector(s)).gridTemplateColumns; }),
      })`);
      assert.strictEqual(g.cab.length, COLUNAS_ESPERADAS.length, `a grade tem ${COLUNAS_ESPERADAS.length} colunas`);
      assert.strictEqual(new Set(g.grades).size, 1, `as linhas não usam a mesma grade: ${JSON.stringify(g.grades)}`);
      alinhadas(g.cab, g.item, "anúncio");
      alinhadas(g.cab, g.grupo, "agrupador");
      alinhadas(g.cab, g.filho, "MLB dentro do agrupador");
    });

    await check("8c — o MLB filho se distingue pelo fundo da linha, sem recuo que desloque a grade", async () => {
      // No molde do Lucratto o filho não tem mais recuo na célula Anúncio
      // (ver "Acertos da comparação lado a lado com o Lucratto" no CSS): o que
      // o separa do agrupador é o fundo levemente cinza da linha.
      const r = await cdp.evaluate(`(function(){
        var fundo = function(sel){ return getComputedStyle(document.querySelector(sel)).backgroundColor; };
        var esq = function(sel){ return Math.round(document.querySelector(sel).getBoundingClientRect().left); };
        return {
          fundoFilho: fundo('.am-mlb[data-item="MLB-A2"]'),
          fundoItem: fundo('.am-row[data-item="MLB-SEMUP"]'),
          esqFilho: esq('.am-mlb[data-item="MLB-A2"] > .am-c--anuncio'),
          esqCab: esq('.am-listagem__head > .am-c--anuncio'),
        }; })()`);
      assert.notStrictEqual(r.fundoFilho, r.fundoItem, `o filho precisa de fundo próprio: ${JSON.stringify(r)}`);
      assert.ok(Math.abs(r.esqFilho - r.esqCab) <= 1, `a célula Anúncio do filho saiu da coluna: ${JSON.stringify(r)}`);
    });

    await check("8d — o MLB dentro da família usa as MESMAS células do anúncio da lista (tipo, Full, Revisado, canal, score)", async () => {
      // MLB-A1: Premium, Full, revisado e de catálogo no fixture.
      const estado = await cdp.evaluate(`(function(){
        var f = document.querySelector('.am-mlb[data-item="MLB-A1"]');
        var meta = f.querySelector('.am-c--anuncio small');
        return {
          meta: meta.textContent.trim(),
          full: Boolean(meta.querySelector('img.am-selo-full[alt="Full"]')),
          revisado: (meta.querySelector('.am-revisado') || {}).textContent || null,
          canal: f.querySelector('.am-c--canal .am-chip').textContent.trim(),
          id: f.querySelector('.am-c--id .am-id__valor').getAttribute('title'),
          gauge: Boolean(f.querySelector('.am-c--score .am-gauge')),
          score: (f.querySelector('.am-c--score .am-gauge__value') || {}).textContent || null,
          scoreAntigo: Boolean(f.querySelector('.am-mlb__score')),
          badges: Boolean(f.querySelector('.am-mlb__badges')),
          menu: (f.querySelector('.am-c--acoes [data-menu-linha]') || { getAttribute: function(){ return null; } }).getAttribute('data-menu-linha'),
        }; })()`);
      assert.ok(estado.meta.startsWith("Premium · SKU SKU-MLB-A1"), `linha de apoio do MLB: ${JSON.stringify(estado.meta)}`);
      assert.strictEqual(estado.full, true, "faltou o selo Full");
      assert.strictEqual(estado.revisado, "Revisado", "faltou a marca Revisado");
      assert.strictEqual(estado.canal, "Catálogo", "catalog_listing vira o canal Catálogo");
      assert.strictEqual(estado.id, "MLB-A1", "o ID da linha é o do próprio MLB");
      assert.strictEqual(estado.gauge, true, "o score usa o mesmo medidor (.am-gauge) da lista");
      assert.strictEqual(estado.score, "62");
      assert.strictEqual(estado.scoreAntigo, false, "não pode sobrar o número de score antigo");
      assert.strictEqual(estado.badges, false, "a fileira de badges saiu da lista");
      assert.strictEqual(estado.menu, "MLB-A1", "o menu ⋯ da linha é do próprio MLB");
    });

    await check("9 — a variação com 2 MLBs aparece UMA vez, Clássico antes de Premium", async () => {
      const up = await cdp.evaluate(`(function(){
        var alvo = Array.from(document.querySelectorAll(
          '${painelFam("FAM-1")} .am-variacao[data-user-product="MLBU-100"]'));
        var linhas = alvo.length ? Array.from(alvo[0].querySelectorAll('.am-mlb')) : [];
        return {
          ocorrencias: alvo.length,
          itens: linhas.map(function(r){ return r.getAttribute('data-item'); }),
          condicoes: linhas.map(function(r){ return r.querySelector('.am-c--anuncio small').textContent.split(' · ')[0].trim(); }),
        }; })()`);
      assert.strictEqual(up.ocorrencias, 1, "a variação foi duplicada na tela");
      // O backend entrega MLB-A1 (Premium) antes de MLB-A2 (Clássico): a tela
      // reordena para a leitura do ML, sem depender de o padrão existir.
      assert.deepStrictEqual(up.itens, ["MLB-A2", "MLB-A1"]);
      assert.deepStrictEqual(up.condicoes, ["Clássico", "Premium"]);
    });

    await check("9b — os MLBs ficam agrupados por variação (MLBU), nas três formas: mista, só Clássico e só Premium", async () => {
      // O nome da variação ainda é calculado (data-nome-origem) mas não é mais
      // desenhado: a tabela do Lucratto não tem sub-cabeçalho de variação.
      const formas = await cdp.evaluate(`(function(){
        return Array.from(document.querySelectorAll('${painelFam("FAM-1")} .am-variacao'))
          .map(function(b){
            return {
              up: b.getAttribute('data-user-product'),
              origem: b.getAttribute('data-nome-origem'),
              mlbs: Array.from(b.querySelectorAll('.am-mlb')).map(function(r){ return r.getAttribute('data-item'); }),
              condicoes: Array.from(b.querySelectorAll('.am-mlb .am-c--anuncio small')).map(function(c){ return c.textContent.split(' · ')[0].trim(); }),
            }; }); })()`);
      assert.deepStrictEqual(formas, [
        { up: "MLBU-100", origem: "sufixo", mlbs: ["MLB-A2", "MLB-A1"], condicoes: ["Clássico", "Premium"] },
        { up: "MLBU-200", origem: "sufixo", mlbs: ["MLB-A3"], condicoes: ["Clássico"] },
        { up: "MLBU-300", origem: "sufixo", mlbs: ["MLB-A4"], condicoes: ["Premium"] },
      ], `a matriz de variações mudou: ${JSON.stringify(formas, null, 2)}`);
    });

    await check("9c — família de uma variação só: um bloco, um MLB, sem irmã", async () => {
      await clicar(cdp, linhaFam("FAM-2"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-2")} .am-mlb')`, "FAM-2 não abriu");
      const f2 = await cdp.evaluate(`(function(){
        var p = document.querySelector('${painelFam("FAM-2")}');
        var b = p.querySelector('.am-variacao');
        return {
          variacoes: p.querySelectorAll('.am-variacao').length,
          mlbs: Array.from(p.querySelectorAll('.am-mlb')).map(function(r){ return r.getAttribute('data-item'); }),
          up: b.getAttribute('data-user-product'),
          origem: b.getAttribute('data-nome-origem'),
          titulo: p.querySelector('.am-mlb .am-anuncio__titulo').textContent.trim(),
          irmas: p.querySelectorAll('.am-mlb--irma').length,
        }; })()`);
      assert.strictEqual(f2.variacoes, 1);
      assert.deepStrictEqual(f2.mlbs, ["MLB-B9"]);
      assert.strictEqual(f2.up, "MLBU-300C");
      // "Caneca Térmica Inox 500ml" não começa por "Caneca Térmica 500ml": o
      // nome cai no título inteiro, nunca num recorte adivinhado.
      assert.strictEqual(f2.origem, "titulo");
      assert.strictEqual(f2.titulo, "Caneca Térmica Inox 500ml", "o MLB mostra o próprio título");
      assert.strictEqual(f2.irmas, 0);
      // Volta a FAM-2 ao estado fechado para não mudar o cenário das próximas.
      await clicar(cdp, linhaFam("FAM-2"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-2")}').hidden === true`, "FAM-2 não colapsou");
    });

    await check("10 — a variação é só agrupamento: sem sub-cabeçalho, sem foco, e o MLBU não aparece escrito na tela", async () => {
      const estado = await cdp.evaluate(`(function(){
        var bloco = document.querySelector('${painelFam("FAM-1")} .am-variacao');
        var ondeApareceMlbu = Array.from(document.querySelectorAll('body *'))
          .filter(function(e){ return !e.children.length && /MLBU-/.test(e.textContent || ''); })
          .map(function(e){ return e.className || e.tagName; });
        return {
          faixaAntiga: document.querySelectorAll('.am-up, .am-up__head, .am-up__contagem').length,
          subCabecalho: document.querySelectorAll('.am-variacao__head, .am-variacao__nome, .am-variacao__id').length,
          tag: bloco.tagName,
          temRole: bloco.hasAttribute('role'),
          temTabindex: bloco.hasAttribute('tabindex'),
          chaveInterna: bloco.getAttribute('data-user-product'),
          ondeApareceMlbu: ondeApareceMlbu,
        }; })()`);
      assert.strictEqual(estado.faixaAntiga, 0, "a faixa antiga do User Product voltou");
      assert.strictEqual(estado.subCabecalho, 0, "o sub-cabeçalho de variação saiu da tabela (molde do Lucratto)");
      assert.strictEqual(estado.tag, "DIV");
      assert.strictEqual(estado.temRole, false, "a variação não pode ser controle: ela não abre nada");
      assert.strictEqual(estado.temTabindex, false, "a variação não pode receber foco: não há ação nela");
      assert.strictEqual(estado.chaveInterna, "MLBU-100", "o MLBU tem de seguir disponível como dado");
      assert.deepStrictEqual(estado.ondeApareceMlbu, [], `MLBU escrito na tela: ${JSON.stringify(estado.ondeApareceMlbu)}`);
    });

    await check("10b — a coluna ID mostra '#<id>' da família (MLB no anúncio) e o botão copiar não expande nem abre o modal", async () => {
      const ids = await cdp.evaluate(`(function(){
        var linha = document.querySelector('${linhaFam("FAM-1")}');
        var cel = linha.querySelector('.am-c--id');
        var btn = cel.querySelector('.am-copiar');
        var antes = linha.getAttribute('aria-expanded');
        if (btn) btn.click();
        var item = document.querySelector('.am-row[data-item="MLB-SEMUP"] .am-c--id');
        return {
          valor: cel.querySelector('.am-id__valor').textContent.trim(),
          titulo: cel.querySelector('.am-id__valor').getAttribute('title'),
          copiar: btn ? btn.getAttribute('data-copiar') : null,
          controle: Boolean(btn && btn.hasAttribute('data-controle')),
          expandiu: linha.getAttribute('aria-expanded') !== antes,
          itemValor: item.querySelector('.am-id__valor').textContent.trim(),
          itemCopiar: item.querySelector('.am-copiar').getAttribute('data-copiar'),
        }; })()`);
      assert.strictEqual(ids.valor, "#FAM-1", `o ID aparece como #<id>: ${JSON.stringify(ids)}`);
      assert.strictEqual(ids.titulo, "ID da família FAM-1");
      assert.strictEqual(ids.copiar, "FAM-1", "o botão de copiar carrega o family_id");
      assert.strictEqual(ids.controle, true, "o botão é controle próprio da linha (data-controle)");
      assert.strictEqual(ids.expandiu, false, "copiar o ID não pode abrir/fechar a família");
      assert.strictEqual(ids.itemValor, "MLB-SEMUP");
      assert.strictEqual(ids.itemCopiar, "MLB-SEMUP");

      await clicar(cdp, '.am-row[data-item="MLB-SEMUP"] .am-c--id .am-copiar');
      await sleep(250);
      assert.strictEqual(await cdp.evaluate("Boolean(document.getElementById('am-det-modal'))"), false,
        "copiar o MLB não pode abrir o modal do anúncio");
    });

    await check("10b3 — status: família com status diferentes mostra 'Misto' com a contagem (dica e leitor de tela)", async () => {
      const r = await cdp.evaluate(`(function(){
        var s = function(sel){ return document.querySelector(sel + ' > .am-c--status .am-situacao'); };
        var f1 = s('${linhaFam("FAM-1")}'), f2 = s('${linhaFam("FAM-2")}'), i = s('.am-row[data-item="MLB-SEMUP"]');
        return {
          f1Texto: f1.textContent.trim(), f1Titulo: f1.getAttribute('title'),
          f1Oculto: (f1.querySelector('.vf-visually-hidden') || {}).textContent || null,
          f2: f2.textContent.trim(), f2Ok: f2.classList.contains('am-situacao--ok'),
          item: i.textContent.trim(),
          cobertura: document.querySelectorAll('.am-cobertura').length,
        }; })()`);
      assert.ok(r.f1Texto.startsWith("Misto"), r.f1Texto);
      assert.strictEqual(r.f1Titulo, "3 ativos · 1 pausado", "só os status com contagem, na dica");
      assert.strictEqual(r.f1Oculto, ": 3 ativos, 1 pausado", "o leitor de tela também ouve a contagem");
      assert.strictEqual(r.f2, "Ativo");
      assert.strictEqual(r.f2Ok, true);
      assert.strictEqual(r.item, "Ativo");
      assert.strictEqual(r.cobertura, 0, "a coluna de estoque mostra só o número (cobertura removida a pedido)");
    });

    await check("10b2 — Tipo e Canal no molde do Lucratto; score é barra compacta com a legenda fora da vista", async () => {
      // O canal da família conta os filhos (1 de 4 é de catálogo -> Misto), e
      // por isso só se resolve depois do detalhe lido em background.
      await waitFor(cdp, `/Misto/.test(document.querySelector('${celula(linhaFam("FAM-1"), "canal")}').textContent)`,
        "o canal da família não contou os filhos de catálogo");
      const r = await cdp.evaluate(`(function(){
        var t = function(sel, col){ return document.querySelector(sel + ' > .am-c--' + col).textContent.trim(); };
        var f1 = '${linhaFam("FAM-1")}', f2 = '${linhaFam("FAM-2")}', it = '.am-row[data-item="MLB-SEMUP"]';
        var gauge = document.querySelector(f1 + ' > .am-c--score .am-gauge');
        var legenda = gauge.querySelector('.am-gauge__legenda');
        return {
          tipo: [t(f1, 'tipo'), t(f2, 'tipo'), t(it, 'tipo')],
          canal: [t(f1, 'canal'), t(f2, 'canal'), t(it, 'canal')],
          canalTitulo: document.querySelector(f1 + ' > .am-c--canal .am-chip').getAttribute('title'),
          gaugeTitulo: gauge.getAttribute('title'),
          legendaVisivel: legenda.getBoundingClientRect().width > 2,
        }; })()`);
      assert.deepStrictEqual(r.tipo, ["Grupo", "Unitário", "Unitário"], "família com 1 anúncio só é Unitário");
      assert.deepStrictEqual(r.canal, ["Misto", "Tradicional", "Tradicional"]);
      assert.strictEqual(r.canalTitulo, "1 de 4 anúncios no catálogo");
      assert.strictEqual(r.gaugeTitulo, "Score baixo (40)", "a legenda do score vai para o title");
      assert.strictEqual(r.legendaVisivel, false, "a legenda do score não ocupa espaço visível");
    });

    /* ── 11: cache — colapsar e reabrir não gasta requisição ────────────── */

    await check("11 — colapsar e reabrir o mesmo agrupador NÃO gasta requisição nova", async () => {
      const antes = pedidos.length;
      await clicar(cdp, linhaFam("FAM-1"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")}').hidden === true`, "não colapsou");
      await clicar(cdp, linhaFam("FAM-1"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")}').hidden === false`, "não reabriu");
      const mlbs = await cdp.evaluate(`document.querySelectorAll('${painelFam("FAM-1")} .am-mlb').length`);
      assert.strictEqual(mlbs, 4, "o conteúdo não voltou ao reabrir");
      assert.strictEqual(contar(/\/familias\/FAM-1/, antes), 0, "reabrir gastou requisição — o cache não funcionou");
    });

    /* ── 12: guarda de corrida entre dois agrupadores ───────────────────── */

    await check("12 — resposta atrasada do agrupador A não pinta o painel do agrupador B", async () => {
      // Recarregar a página é o jeito honesto de zerar o cache da FAM-1 sem
      // abrir um hook de teste dentro do código de produção.
      atrasoDetalheFamilia = { "FAM-1": 700 };
      pedidos.length = 0;
      await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/anuncios-meli.html?cliente=n97&conta=42` });
      await waitFor(cdp, "document.querySelector('.am-row--grupo')", "a lista não voltou depois do reload");

      await clicar(cdp, linhaFam("FAM-1"));
      await clicar(cdp, linhaFam("FAM-2"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-2")} .am-mlb')`, "o agrupador B não carregou");

      const b = await cdp.evaluate(`(function(){
        return Array.from(document.querySelectorAll('${painelFam("FAM-2")} .am-mlb'))
          .map(function(r){ return r.getAttribute('data-item'); }); })()`);
      assert.deepStrictEqual(b, ["MLB-B9"], "o painel do agrupador B recebeu dados de outro agrupador");

      // Espera a resposta atrasada de A chegar e confirma que ela foi para o
      // painel de A, sem contaminar o de B.
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")} .am-mlb')`, "o agrupador A não carregou depois do atraso");
      const depois = await cdp.evaluate(`(function(){
        return Array.from(document.querySelectorAll('${painelFam("FAM-2")} .am-mlb'))
          .map(function(r){ return r.getAttribute('data-item'); }); })()`);
      assert.deepStrictEqual(depois, ["MLB-B9"], "a resposta atrasada de A sobrescreveu o painel de B");
      atrasoDetalheFamilia = {};
    });

    /* ── 13: troca de conta invalida o cache ───────────────────────────── */

    await check("13 — trocar de conta limpa o cache: o agrupador não volta com dados da conta anterior", async () => {
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")} .am-mlb')`, "FAM-1 precisa estar carregada antes da troca");
      // O MLBU não aparece na tela, mas continua sendo a chave do agrupamento:
      // é por ele que se comprova QUAL conta pintou o painel.
      const antesTroca = await cdp.evaluate(
        `document.querySelector('${painelFam("FAM-1")} .am-variacao').getAttribute('data-user-product')`);
      assert.strictEqual(antesTroca, "MLBU-100");

      const desde = pedidos.length;
      await cdp.evaluate("window.VF.context.setConta('43')");
      await waitFor(cdp, `(function(){ var t = document.querySelector('.am-row--grupo .am-row__titulo');
        return t && t.textContent === 'FAMÍLIA DA LOJA B'; })()`,
        "a lista não trocou junto com a conta");

      const abertas = await cdp.evaluate("document.querySelectorAll('.am-row--grupo[aria-expanded=\"true\"]').length");
      assert.strictEqual(abertas, 0, "o agrupador continuou expandido depois da troca de conta");

      // O cache velho (family_id "FAM-1" da conta 42) foi limpo na troca: o
      // pré-carregamento em background da conta NOVA busca de novo, mesmo o
      // family_id sendo o MESMO texto nas duas contas do fixture.
      await waitForNode(() => pedidos.slice(desde).some((u) => /^\/anuncios-meli\/familias\/FAM-1\?.*clienteContaId=43/.test(u)),
        "o pré-carregamento em background da conta nova não buscou o detalhe de novo");

      await clicar(cdp, linhaFam("FAM-1"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")} .am-mlb')`, "o agrupador da nova conta não carregou");
      const up = await cdp.evaluate(
        `document.querySelector('${painelFam("FAM-1")} .am-variacao').getAttribute('data-user-product')`);
      assert.strictEqual(up, "MLBU-900", "veio o dado cacheado da conta anterior — o cache velho vazou para a conta nova");
    });

    /* ── 14 e 15: os cards de KPI valem para a lista inteira ────────────── */

    await check("14 — nenhum card de KPI fica desabilitado", async () => {
      const estado = await cdp.evaluate(`(function(){
        var m = {};
        document.querySelectorAll('#am-resumo [data-kpi]').forEach(function(b){ m[b.getAttribute('data-kpi')] = b.disabled; });
        return m; })()`);
      const desabilitados = Object.keys(estado).filter((k) => estado[k]);
      assert.deepStrictEqual(desabilitados, [],
        `com uma lista só, nenhum card pode ficar fora: ${JSON.stringify(desabilitados)}`);
      assert.ok(Object.keys(estado).length >= 8, "os cards de KPI não montaram");
    });

    await check("15 — clicar num card de KPI recorta a lista única", async () => {
      // Volta para a conta 42, que tem os três tipos de linha.
      await cdp.evaluate("window.VF.context.setConta('42')");
      await waitFor(cdp, "document.querySelectorAll('.am-listagem > .am-row').length === 4", "a lista da conta 42 não voltou");
      const antes = pedidos.length;
      await clicar(cdp, '#am-resumo [data-kpi="sem_sku"]');
      await waitFor(cdp, "document.querySelectorAll('.am-listagem > .am-row').length === 1", "o filtro não recortou a lista");
      const pedido = pedidos.slice(antes).filter((u) => /^\/anuncios-meli\/familias\?/.test(u)).pop();
      assert.ok(/[?&]filtro=sem_sku/.test(pedido || ""), `o filtro não chegou à lista única: ${pedido}`);
      assert.strictEqual(contar(/^\/anuncios-meli\?/, antes), 0, "o filtro caiu na listagem plana");
      const indicador = await cdp.evaluate("document.getElementById('am-filtros-ativos').classList.contains('am-hidden')");
      assert.strictEqual(indicador, false, "o filtro ligado pelo operador precisa contar como filtro ativo");
      // Desliga para não contaminar as verificações seguintes.
      await clicar(cdp, '#am-resumo [data-kpi="sem_sku"]');
      await waitFor(cdp, "document.querySelectorAll('.am-listagem > .am-row').length === 4", "o filtro não foi desligado");
    });

    await check("15b — cards combinam: Ativos + Sem custo + Sem SKU vão juntos; Total limpa tudo", async () => {
      const ultimoPedidoLista = (desde) => pedidos.slice(desde).filter((u) => /^\/anuncios-meli\/familias\?/.test(u)).pop() || "";
      // Espera o pedido da lista do ÚLTIMO clique (o card repinta na hora; o
      // fetch chega um instante depois).
      const pedidoCom = async (desde, casa) => {
        for (let t = 0; t < 100; t++) {
          const p = ultimoPedidoLista(desde);
          if (p) { const q = new URLSearchParams(p.split("?")[1]); if (casa(q)) return q; }
          await new Promise((r) => setTimeout(r, 50));
        }
        return new URLSearchParams(ultimoPedidoLista(desde).split("?")[1]);
      };
      let antes = pedidos.length;
      await clicar(cdp, '#am-resumo [data-kpi="ativos"]');
      await waitFor(cdp, "document.querySelectorAll('#am-resumo .am-kpi.is-active').length === 1", "Ativos não ficou ativo");
      await clicar(cdp, '#am-resumo [data-kpi="sem_custo"]');
      await clicar(cdp, '#am-resumo [data-kpi="sem_sku"]');
      await waitFor(cdp, "document.querySelectorAll('#am-resumo .am-kpi.is-active').length === 3", "os três cards precisam ficar ativos juntos");
      const qs = await pedidoCom(antes, (p) => p.get("filtro") === "sem_custo,sem_sku");
      assert.strictEqual(qs.get("status"), "active");
      assert.strictEqual(qs.get("filtro"), "sem_custo,sem_sku");
      const indicador = await cdp.evaluate("document.getElementById('am-filtros-ativos').textContent");
      assert.strictEqual(indicador, "3 filtros ativos");

      // Desligar um card tira só ele.
      antes = pedidos.length;
      await clicar(cdp, '#am-resumo [data-kpi="sem_custo"]');
      await waitFor(cdp, "document.querySelectorAll('#am-resumo .am-kpi.is-active').length === 2", "desligar um card não pode derrubar os outros");
      const qs2 = await pedidoCom(antes, (p) => p.get("filtro") === "sem_sku");
      assert.strictEqual(qs2.get("status"), "active");
      assert.strictEqual(qs2.get("filtro"), "sem_sku");

      // "Total" limpa todos.
      antes = pedidos.length;
      await clicar(cdp, '#am-resumo [data-kpi="total"]');
      await waitFor(cdp, "document.querySelectorAll('#am-resumo .am-kpi.is-active').length === 0", "Total precisa limpar todos os cards");
      const qs3 = await pedidoCom(antes, (p) => !p.get("filtro") && !p.get("status"));
      assert.strictEqual(qs3.get("status"), null);
      assert.strictEqual(qs3.get("filtro"), null);
      await waitFor(cdp, "document.querySelectorAll('.am-listagem > .am-row').length === 4", "a lista não voltou inteira");
    });

    /* ── 16 e 17: as duas formas de linha abrem o mesmo modal ───────────── */

    await check("16 — linha MLB do agrupador: o menu ⋯ age sobre o MLB CERTO, e o clique na linha abre o modal dele", async () => {
      await clicar(cdp, linhaFam("FAM-1"));
      await waitFor(cdp, "document.querySelector('.am-mlb')", "o agrupador não trouxe linhas MLB");

      // Alvo escolhido de propósito: a segunda linha de MLBU-100 (a irmã,
      // MLB-A1) — se alguma ação usasse o identificador do grupo ou o do
      // primeiro filho, é aqui que apareceria.
      const alvo = await cdp.evaluate(`(function(){
        var r = document.querySelectorAll('.am-variacao[data-user-product="MLBU-100"] .am-mlb')[1];
        return { item: r.getAttribute('data-item'), irma: r.classList.contains('am-mlb--irma'),
                 linkAntigo: Boolean(r.querySelector('.am-row__link')) }; })()`);
      assert.strictEqual(alvo.item, "MLB-A1");
      assert.strictEqual(alvo.irma, true);
      assert.strictEqual(alvo.linkAntigo, false, "o link externo solto na linha saiu: agora mora no menu ⋯");

      // "Abrir no Mercado Livre" é permalink por ITEM, nunca do grupo.
      await cdp.evaluate("window.__abertos = []; window.open = function (u) { window.__abertos.push(u); return null; };");
      await clicar(cdp, '.am-mlb[data-item="MLB-A1"] [data-menu-linha]');
      await waitFor(cdp, "document.getElementById('am-menu-linha')", "o menu ⋯ da linha não abriu");
      const menu = await cdp.evaluate(`(function(){
        var m = document.getElementById('am-menu-linha');
        return {
          role: m.getAttribute('role'),
          acoes: Array.from(m.querySelectorAll('[data-menu-acao]')).map(function(b){ return b.getAttribute('data-menu-acao'); }),
          botaoAberto: document.querySelector('.am-mlb[data-item="MLB-A1"] [data-menu-linha]').getAttribute('aria-expanded'),
          modal: Boolean(document.getElementById('am-det-modal')),
        }; })()`);
      assert.strictEqual(menu.role, "menu");
      assert.deepStrictEqual(menu.acoes, ["detalhe", "copiar", "ml"]);
      assert.strictEqual(menu.botaoAberto, "true");
      assert.strictEqual(menu.modal, false, "abrir o menu ⋯ não pode abrir o modal da linha");
      await clicar(cdp, '#am-menu-linha [data-menu-acao="ml"]');
      const depois = await cdp.evaluate("({ abertos: window.__abertos, menu: Boolean(document.getElementById('am-menu-linha')) })");
      assert.deepStrictEqual(depois.abertos, ["https://produto.mercadolivre.com.br/MLB-A1"],
        `o "Abrir no Mercado Livre" do filho não aponta para o próprio MLB: ${JSON.stringify(depois.abertos)}`);
      assert.strictEqual(depois.menu, false, "escolher uma ação fecha o menu");

      const antes = pedidos.length;
      await clicar(cdp, '.am-variacao[data-user-product="MLBU-100"] .am-mlb--irma');
      await waitFor(cdp, "document.querySelector('.am-det-modal')", "o modal não abriu pela linha do agrupador");
      await waitFor(cdp, "document.getElementById('am-det-titulo')", "o modal não terminou de carregar");
      const m = await cdp.evaluate(`(function(){
        var e = document.querySelector('.am-det-modal');
        return { role: e.getAttribute('role'), modal: e.getAttribute('aria-modal') }; })()`);
      assert.strictEqual(m.role, "dialog");
      assert.strictEqual(m.modal, "true");
      assert.strictEqual(contar(/^\/anuncios-meli\/MLB-A1\?/, antes), 1,
        "o modal precisa pedir o detalhe do MLB clicado");
      // Nenhuma requisição de detalhe pode sair com o identificador do grupo.
      assert.strictEqual(contar(/^\/anuncios-meli\/FAM-/, 0), 0,
        "alguma ação de item saiu com family_id no lugar do item_id");
    });

    await check("17 — clicar no anúncio individual abre o MESMO modal, direto", async () => {
      await clicar(cdp, '.am-det-modal [data-acao="fechar"]');
      await waitFor(cdp, "!document.querySelector('.am-det-modal')", "o modal não fechou");
      const antes = pedidos.length;
      await clicar(cdp, '.am-row[data-item="MLB-SEMUP"]');
      await waitFor(cdp, "document.querySelector('.am-det-modal')", "o modal não abriu pela linha individual");
      await waitFor(cdp, "document.getElementById('am-det-titulo')", "o modal não terminou de carregar");
      assert.strictEqual(contar(/^\/anuncios-meli\/MLB-SEMUP\?/, antes), 1,
        "a linha individual precisa abrir o detalhe do próprio MLB");
    });

    /* ── 18 a 21: a capa do agrupador é a que o backend escolheu ────────── */

    // O reload devolve a tela ao contexto da conta 42 e fecha o modal do 17.
    // Guardo os erros de JS acumulados até aqui porque o documento novo zera
    // window.__erros e a última verificação precisa cobrir a sessão inteira.
    // Acumulador de erros de JS entre os vários reloads deste arquivo: cada
    // Page.navigate reinicia window.__erros (o script que o zera roda de
    // novo em todo documento novo), então cada reload precisa somar o que já
    // tinha antes de navegar — a checagem final soma tudo + o que sobrou.
    let errosAcumulados = await cdp.evaluate("window.__erros || []");
    pedidos.length = 0;
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/anuncios-meli.html?cliente=n97&conta=42` });
    await waitFor(cdp, "document.querySelector('.am-row--grupo')", "a lista não voltou depois do reload");

    // Recarrega a tela do zero (ordenação e caches limpos), somando antes os
    // erros de JS do documento que vai embora (cada documento novo zera
    // window.__erros).
    const recarregar = async () => {
      errosAcumulados = errosAcumulados.concat(await cdp.evaluate("window.__erros || []"));
      await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/anuncios-meli.html?cliente=n97&conta=42` });
      await waitFor(cdp, "document.querySelector('.am-listagem .am-row')", "a lista não recarregou");
    };


    const capaDe = (familyId) => `(function(){
      var m = document.querySelector(${JSON.stringify(linhaFam(familyId) + " > .am-c--anuncio .am-anuncio")});
      var img = m && m.querySelector('img.am-foto');
      return { temImg: Boolean(img), src: img ? img.getAttribute('src') : null,
               temPlaceholder: Boolean(m && m.querySelector('.am-foto--vazia')) }; })()`;

    await check("18 — o agrupador FECHADO já mostra a capa escolhida pela API", async () => {
      // A capa vem PRONTA na lista (cover.thumbnail) — não depende da busca
      // de detalhe, que agora roda sozinha em BACKGROUND para todo
      // agrupador visível (é dali que vêm as métricas 7d agregadas, nunca a
      // capa). Por isso a verificação não é mais "zero chamada de detalhe":
      // é "a capa certa aparece MESMO SEM esperar essa chamada responder".
      const capa = await cdp.evaluate(capaDe("FAM-1"));
      assert.strictEqual(capa.temImg, true, "o agrupador fechado continuou no placeholder cinza");
      assert.strictEqual(capa.src, CAPA_FAM1, "a capa não é a que veio em cover.thumbnail");
      assert.strictEqual(capa.temPlaceholder, false, "o ícone de placeholder ficou junto da imagem");
    });

    await check("19 — agrupador sem capa na API mantém o placeholder", async () => {
      const capa = await cdp.evaluate(capaDe("FAM-2"));
      assert.strictEqual(capa.temImg, false, "inventou imagem para um agrupador sem cover.thumbnail");
      assert.strictEqual(capa.temPlaceholder, true, "sem capa a moldura precisa manter o ícone");
    });

    await check("20 — expandir não altera a capa: quem decide é o backend", async () => {
      await clicar(cdp, linhaFam("FAM-1"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")} .am-mlb')`, "FAM-1 não abriu");
      const fam1 = await cdp.evaluate(capaDe("FAM-1"));
      assert.strictEqual(fam1.src, CAPA_FAM1,
        `a expansão trocou a capa pela imagem de um item (${fam1.src})`);

      // FAM-2 é o caso decisivo: o item TEM imagem e a API disse que o
      // agrupador não tem capa. Se o front voltar a deduzir, se entrega aqui.
      await clicar(cdp, linhaFam("FAM-2"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-2")} .am-mlb')`, "FAM-2 não abriu");
      const fam2 = await cdp.evaluate(capaDe("FAM-2"));
      assert.strictEqual(fam2.temImg, false,
        `o front recalculou a capa a partir dos itens (${fam2.src})`);
      assert.strictEqual(fam2.temPlaceholder, true);
    });

    await check("21 — a busca troca a capa conforme a variação relevante da API", async () => {
      const antes = pedidos.length;
      await cdp.evaluate(`(function(){
        var i = document.getElementById('am-busca');
        i.value = 'Azul';
        i.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitFor(cdp,
        `(function(){ var i = document.querySelector('${linhaFam("FAM-1")} img.am-foto');
           return i && i.getAttribute('src') === ${JSON.stringify(CAPA_FAM1_BUSCA)}; })()`,
        "a capa não acompanhou a busca");
      const pedido = pedidos.slice(antes).filter((u) => /^\/anuncios-meli\/familias\?/.test(u)).pop();
      assert.ok(/[?&]q=Azul/.test(pedido || ""), `a busca não chegou à lista: ${pedido}`);
      assert.strictEqual(contar(/^\/anuncios-meli\?/, antes), 0, "a busca também disparou a listagem plana");
    });

    /* ── 23 a 27: estoque editável na linha do MLB ──────────────────────── */

    // O cenário volta ao estado sem busca (a 21 deixou q=Azul, e com ele a
    // lista só tem FAM-1).
    const abrirFam1Limpo = async () => {
      await cdp.evaluate(`(function(){
        var i = document.getElementById('am-busca');
        i.value = '';
        i.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitFor(cdp, `document.querySelector('${linhaFam("FAM-2")}')`, "a lista não voltou ao estado sem busca");
      if (!(await cdp.evaluate(`document.querySelector('${painelFam("FAM-1")} .am-mlb') !== null`))) {
        await clicar(cdp, linhaFam("FAM-1"));
      }
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")} .am-mlb')`, "FAM-1 não reabriu");
    };

    const celEstoque = (item) => `.am-mlb[data-item="${item}"] .am-estoque`;

    await check("23 — a célula de estoque do MLB é editável e NÃO abre o modal", async () => {
      await abrirFam1Limpo();
      const antes = pedidos.length;
      await clicar(cdp, `${celEstoque("MLB-A2")} .am-estoque__btn`);
      await waitFor(cdp, `document.querySelector('${celEstoque("MLB-A2")} .am-estoque__input')`,
        "o clique no estoque não abriu o campo");
      const estado = await cdp.evaluate(`(function(){
        var inp = document.querySelector('${celEstoque("MLB-A2")} .am-estoque__input');
        var cel = document.querySelector('${celEstoque("MLB-A2")}');
        var col = function(sel){ var e = document.querySelector(sel);
          return e ? Math.round(e.getBoundingClientRect().left) : null; };
        return {
          valor: inp.value,
          focado: document.activeElement === inp,
          modalAberto: Boolean(document.getElementById('am-det-titulo')),
          // Editar não pode mexer na grade: a célula continua na coluna de
          // estoque, alinhada ao cabeçalho.
          xCelula: Math.round(cel.closest('.am-c').getBoundingClientRect().left),
          xCabecalho: col('.am-listagem__head > .am-c--estoque'),
          dentroDaColuna: cel.closest('.am-c').classList.contains('am-c--estoque'),
        }; })()`);
      assert.strictEqual(estado.valor, "100", "o campo tem de abrir com o estoque atual");
      assert.strictEqual(estado.focado, true, "o campo tem de receber o foco para o operador digitar direto");
      assert.strictEqual(estado.modalAberto, false,
        "o clique na célula de estoque abriu o modal do anúncio — a célula é controle próprio da linha");
      assert.strictEqual(estado.xCelula, estado.xCabecalho,
        `editar deslocou a coluna de estoque (${estado.xCelula} vs ${estado.xCabecalho})`);
      assert.strictEqual(contar(/\/estoque/, antes), 0, "abrir o campo não pode escrever nada");
    });

    await check("24 — Esc cancela sem escrever no Mercado Livre", async () => {
      const antes = pedidos.length;
      await cdp.evaluate(`(function(){
        var inp = document.querySelector('${celEstoque("MLB-A2")} .am-estoque__input');
        inp.value = '77';
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      })()`);
      await waitFor(cdp, `document.querySelector('${celEstoque("MLB-A2")} .am-estoque__btn')`,
        "Esc não devolveu a célula ao estado de leitura");
      const estado = await cdp.evaluate(`(function(){
        return {
          texto: document.querySelector('${celEstoque("MLB-A2")} .am-estoque__btn').textContent.trim(),
          modalAberto: Boolean(document.getElementById('am-det-titulo')),
        }; })()`);
      assert.strictEqual(estado.texto, "100", "Esc tem de restaurar o valor anterior");
      assert.strictEqual(estado.modalAberto, false, "o Esc dentro do campo não pode vazar para a linha");
      assert.strictEqual(contar(/\/estoque/, antes), 0, "Esc não pode ter escrito no Mercado Livre");
    });

    await check("25 — Enter salva, e o irmão do MESMO MLBU acompanha o estoque", async () => {
      // A regra do ML: available_quantity é replicado em todos os itens do
      // mesmo user_product_id. Salvar a partir do Clássico tem de mover o
      // Premium junto — e a lista de irmãos vem do servidor, não é deduzida.
      const antes = pedidos.length;
      escritasEstoque.length = 0;
      await clicar(cdp, `${celEstoque("MLB-A2")} .am-estoque__btn`);
      await waitFor(cdp, `document.querySelector('${celEstoque("MLB-A2")} .am-estoque__input')`, "o campo não abriu");
      await cdp.evaluate(`(function(){
        var inp = document.querySelector('${celEstoque("MLB-A2")} .am-estoque__input');
        inp.value = '55';
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`);
      await waitFor(cdp,
        `(function(){ var b = document.querySelector('${celEstoque("MLB-A2")} .am-estoque__btn');
           return b && b.textContent.trim() === '55'; })()`,
        "o estoque salvo não apareceu na célula");

      assert.strictEqual(escritasEstoque.length, 1, "esperava exatamente uma escrita");
      assert.strictEqual(escritasEstoque[0].itemId, "MLB-A2");
      assert.strictEqual(escritasEstoque[0].corpo.estoque, 55);
      assert.strictEqual(escritasEstoque[0].corpo.clienteSlug, "n97");
      assert.strictEqual(contar(/^\/anuncios-meli\/MLB-A2\/estoque/, antes), 1);

      const depois = await cdp.evaluate(`(function(){
        var ler = function(item){
          var b = document.querySelector('.am-mlb[data-item="' + item + '"] .am-estoque .am-estoque__btn');
          return b ? b.textContent.trim() : null; };
        return {
          editado: ler('MLB-A2'),
          irmao: ler('MLB-A1'),
          outraVariacao: ler('MLB-A3'),
          // O Enter que salva não pode subir para a linha, que trata Enter
          // como "abrir o modal". Salvar substitui o conteudo da celula e
          // desliga o campo do documento, entao um guard que dependa de
          // closest() a partir do alvo ja nao acha a celula: a barreira tem
          // de vir ANTES de mexer no DOM.
          modalAberto: Boolean(document.getElementById('am-det-titulo')),
        }; })()`);
      assert.strictEqual(depois.modalAberto, false, "o Enter de salvar abriu o modal do anúncio");
      assert.strictEqual(depois.editado, "55");
      assert.strictEqual(depois.irmao, "55",
        "o irmão do mesmo MLBU tem de acompanhar: o ML replica available_quantity por User Product");
      assert.strictEqual(depois.outraVariacao, "100",
        "outra variação (outro MLBU) não pode se mover — a replicação é por UP, não por família");
    });

    await check("26 — o estoque agregado do agrupador acompanha, somando por MLBU", async () => {
      // 55 (MLBU-100, que tem 2 MLBs) + 100 + 100 = 255. Se a tela somasse
      // item a item daria 310, que é o bug que a listagem unificada corrigiu.
      const agregado = await cdp.evaluate(
        `document.querySelector('${celula(linhaFam("FAM-1"), "estoque")} .am-num').textContent.trim()`);
      assert.strictEqual(agregado, "255 un",
        `o agregado do agrupador não acompanhou a edição somando por MLBU: ${agregado}`);
      // A expansão continua aberta: repintar a linha-mãe não pode fechar o
      // painel e tirar o operador de onde ele estava.
      const aberto = await cdp.evaluate(
        `(function(){ var p = document.querySelector('${painelFam("FAM-1")}');
           return { visivel: p && !p.hidden, mlbs: p ? p.querySelectorAll('.am-mlb').length : 0,
                    aria: document.querySelector('${linhaFam("FAM-1")}').getAttribute('aria-expanded') }; })()`);
      assert.deepStrictEqual(aberto, { visivel: true, mlbs: 4, aria: "true" },
        "salvar o estoque fechou ou esvaziou a expansão");
    });

    await check("27 — recusa do Mercado Livre: a célula volta ao valor anterior e o motivo aparece", async () => {
      estoqueHandler = () => ({
        ok: false,
        codigo: "item.available_quantity.invalid",
        motivo: "O Mercado Livre recusou esta quantidade para o anúncio.",
      });
      try {
        // O aviso de sucesso da 25 ainda pode estar na tela (os toasts vivem
        // ~3s): limpar a pilha é o que garante que o aviso lido aqui é O desta
        // verificação.
        await cdp.evaluate(`(function(){
          var s = document.getElementById('am-toast-stack');
          if (s) s.innerHTML = '';
        })()`);
        await clicar(cdp, `${celEstoque("MLB-A2")} .am-estoque__btn`);
        await waitFor(cdp, `document.querySelector('${celEstoque("MLB-A2")} .am-estoque__input')`, "o campo não abriu");
        await cdp.evaluate(`(function(){
          var inp = document.querySelector('${celEstoque("MLB-A2")} .am-estoque__input');
          inp.value = '9';
          inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        })()`);
        await waitFor(cdp, "document.querySelector('.vf-toast')", "a recusa do ML não virou aviso na tela");
        const estado = await cdp.evaluate(`(function(){
          return {
            texto: document.querySelector('${celEstoque("MLB-A2")} .am-estoque__btn').textContent.trim(),
            irmao: document.querySelector('.am-mlb[data-item="MLB-A1"] .am-estoque__btn').textContent.trim(),
            aviso: document.querySelector('.vf-toast').innerText,
            toastDeErro: Boolean(document.querySelector('.vf-toast.is-danger')),
          }; })()`);
        assert.strictEqual(estado.texto, "55",
          "recusado pelo ML, o número na tela tem de ser o de antes — nunca o que o operador digitou");
        assert.strictEqual(estado.irmao, "55", "uma recusa não pode mover o irmão");
        assert.match(estado.aviso, /recusou esta quantidade/,
          `o motivo do ML precisa chegar ao operador: ${estado.aviso}`);
        assert.strictEqual(estado.toastDeErro, true, "a recusa tem de ser sinalizada como erro");
      } finally {
        estoqueHandler = null;
      }
    });

    await check("27b — o anúncio individual também edita estoque; o agrupador e o item legado COM variações NÃO", async () => {
      // "Cada linha MLB" inclui o anúncio sem agrupamento: ele é um MLB como
      // qualquer outro. A linha do AGRUPADOR é uma exceção, e não por
      // esquecimento: o estoque dela é a soma das variações, não um número
      // que exista no Mercado Livre para ser escrito. O item LEGADO COM
      // variações (MLB-SEMUP, variations_count 24) é a OUTRA exceção, pela
      // mesma razão de fundo: o ML trata available_quantity da raiz do item
      // como agregado quando há variations[] (variacoes.md, "Modificar
      // estoque") — só a linha de cada variação (ver checks 7f/38f) pode
      // escrever. MLB-SEMVAR (mesmo "sem UP", mas SEM variações no ML) é quem
      // prova o caso individual editável de verdade.
      const onde = await cdp.evaluate(`(function(){
        return {
          individual: Boolean(document.querySelector('.am-row[data-item="MLB-SEMVAR"] .am-estoque')),
          agrupador: Boolean(document.querySelector('${linhaFam("FAM-1")} .am-estoque')),
          itemLegadoComVariacoes: Boolean(document.querySelector('.am-row[data-item="MLB-SEMUP"] .am-estoque')),
        }; })()`);
      assert.strictEqual(onde.individual, true, "o anúncio individual sem variações precisa ter estoque editável");
      assert.strictEqual(onde.agrupador, false,
        "a linha do agrupador não pode ter estoque editável: o número dela é soma, não dado do ML");
      assert.strictEqual(onde.itemLegadoComVariacoes, false,
        "item legado COM variações não pode editar estoque no card principal: isso é por variação (ver 7f/38f)");

      const antes = pedidos.length;
      escritasEstoque.length = 0;
      await clicar(cdp, '.am-row[data-item="MLB-SEMVAR"] .am-estoque .am-estoque__btn');
      await waitFor(cdp, `document.querySelector('.am-row[data-item="MLB-SEMVAR"] .am-estoque__input')`,
        "o campo não abriu no anúncio individual");
      await cdp.evaluate(`(function(){
        var inp = document.querySelector('.am-row[data-item="MLB-SEMVAR"] .am-estoque__input');
        inp.value = '0';
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`);
      await waitFor(cdp,
        `(function(){ var b = document.querySelector('.am-row[data-item="MLB-SEMVAR"] .am-estoque__btn');
           return b && b.textContent.trim() === '0'; })()`,
        "o estoque 0 não apareceu na linha do anúncio individual");

      assert.strictEqual(escritasEstoque.length, 1);
      assert.strictEqual(escritasEstoque[0].corpo.estoque, 0, "zero tem de chegar ao servidor como 0");
      assert.strictEqual(contar(/^\/anuncios-meli\/MLB-SEMVAR\/estoque/, antes), 1);

      // available_quantity = 0 pausa o anúncio no ML. O status na linha vem do
      // que o servidor reportou — deixá-la "Ativo" seria a tela mentindo.
      const depois = await cdp.evaluate(`(function(){
        var r = document.querySelector('.am-row[data-item="MLB-SEMVAR"]');
        return {
          status: r.querySelector('.am-c--status .am-situacao').textContent.trim(),
          estoque: r.querySelector('.am-estoque__btn').textContent.trim(),
          modalAberto: Boolean(document.getElementById('am-det-titulo')),
        }; })()`);
      assert.strictEqual(depois.estoque, "0");
      assert.strictEqual(depois.status, "Pausado",
        "estoque 0 pausa o anúncio no ML: a linha tem de acompanhar o status que o servidor devolveu");
      assert.strictEqual(depois.modalAberto, false, "editar o estoque abriu o modal do anúncio");
    });

    /* ── 29 a 38: Métricas últ. 7 dias + Margem ─────────────────────────
     *
     * Bloco isolado com reload próprio: as verificações de "antes/depois da
     * resposta" precisam de uma página recém-carregada, sem cache de
     * performance de nenhuma verificação anterior. Margem projetada NÃO
     * passa mais por /performance (migrou pro snapshot, já vem PRONTA na
     * própria resposta de /familias e /familias/:familyId — ver missão
     * "migrar exibição de margem projetada para o snapshot") — só métricas
     * 7d/faturamento/Curva ABC continuam assíncronos, com "carregando".
     */

    errosAcumulados = errosAcumulados.concat(await cdp.evaluate("window.__erros || []"));
    pedidos.length = 0;
    chamadasPerformance.length = 0;
    chamadasPrecosAoVivo.length = 0;
    atrasoPerformance = 400; // atraso proposital: dá tempo de observar o "carregando" antes da resposta
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/anuncios-meli.html?cliente=n97&conta=42` });
    await waitFor(cdp, "document.querySelector('.am-row[data-item]')", "a lista não voltou depois do reload");

    await check("29 — a linha já está completa (título, preço, margem) ANTES de /performance responder; Vendidos/Faturamento/Lucro nascem 'carregando'", async () => {
      const estado = await cdp.evaluate(`(function(){
        var r = document.querySelector('.am-row[data-item="MLB-SEMUP"]');
        var f = document.querySelector('${linhaFam("FAM-1")}');
        var titulos = function(l){ return ['vendidos', 'faturamento', 'lucro'].map(function(k){
          var c = l.querySelector('.am-c--' + k + ' .am-falta'); return c ? c.getAttribute('title') : null; }); };
        return {
          tituloExiste: Boolean(r.querySelector('.am-anuncio__titulo')),
          precoExiste: /49,90/.test(r.querySelector('.am-c--preco').textContent),
          periodoItem: titulos(r),
          periodoFamilia: titulos(f),
          margemCarregando: r.querySelector('.am-margem').classList.contains('am-margem--carregando'),
          margemValor: (r.querySelector('.am-margem__valor') || {}).textContent || null,
          agrupadorMargemTexto: f.querySelector('.am-c--margem .am-margem').textContent.trim(),
        }; })()`);
      assert.strictEqual(estado.tituloExiste, true, "a lista não pode esperar /performance para renderizar o resto da linha");
      assert.strictEqual(estado.precoExiste, true);
      estado.periodoItem.concat(estado.periodoFamilia).forEach((t, i) =>
        assert.ok(/^Carregando/.test(t || ""), `a célula ${i} do período tem de nascer 'carregando': ${JSON.stringify(estado)}`));
      assert.strictEqual(estado.margemCarregando, false, "margem projetada NUNCA passa por 'carregando' — vem pronta na própria resposta da listagem");
      assert.strictEqual(estado.margemValor, "25,0%", "o valor já está correto no PRIMEIRO frame, sem esperar nenhuma resposta assíncrona");
      assert.strictEqual(estado.agrupadorMargemTexto, "—", "família sem faixa no snapshot (e sem filho ao vivo) mostra '—'");
    });

    await check("30 — depois que /performance responde, o período resolve ('Sem venda' quando não vendeu) e a margem ao vivo do Motor assume", async () => {
      atrasoPerformance = 0;
      await waitFor(cdp, `document.querySelector('.am-row[data-item="MLB-SEMUP"] .am-c--vendidos .am-sem-venda')`,
        "o período do anúncio não resolveu depois da resposta");
      await waitFor(cdp, `document.querySelector('${linhaFam("FAM-1")} .am-c--vendidos .am-sem-venda')`,
        "o período consolidado da família não resolveu depois da resposta");
      const dados = await cdp.evaluate(`(function(){
        var r = document.querySelector('.am-row[data-item="MLB-SEMUP"]');
        return {
          periodo: ['vendidos', 'faturamento', 'lucro'].map(function(k){ return r.querySelector('.am-c--' + k).textContent.trim(); }),
          margemValor: (r.querySelector('.am-margem__valor') || {}).textContent || null,
          tip: (r.querySelector('.am-c--margem .vf-info__tip') || {}).textContent || null,
        }; })()`);
      assert.deepStrictEqual(dados.periodo, ["Sem venda", "Sem venda", "Sem venda"], JSON.stringify(dados.periodo));
      assert.strictEqual(dados.margemValor, "25,0%");
      assert.ok(/calculada agora pelo Motor/.test(dados.tip || ""), `a margem exibida passou a ser a do Motor: ${dados.tip}`);
    });

    await check("30b — a coluna de métricas dos últimos 7 dias saiu da lista (nem célula, nem soma no agrupador)", async () => {
      const n = await cdp.evaluate("document.querySelectorAll('.am-metricas7d, [data-metricas-item], .am-metricas7d-trigger').length");
      assert.strictEqual(n, 0, "sobrou célula de métricas 7d na lista");
    });

    await check("30c — item com promoção ativa (preco_original) mostra o vigente e a etiqueta com o preço cheio na dica", async () => {
      const preco = await cdp.evaluate(`(function(){
        var cel = document.querySelector('.am-row[data-item="MLB-SEMUP"] .am-c--preco .am-preco');
        var p = cel.querySelector('.am-promo');
        return {
          temClassePromo: cel.classList.contains('am-preco--promo'),
          atual: cel.querySelector('.am-num').textContent.trim(),
          dica: p ? p.getAttribute('data-dica') : null,
          riscado: Boolean(cel.querySelector('.am-preco-original')),
          ordem: Array.from(cel.children).map(function(e){ return e.className; }),
        }; })()`);
      assert.strictEqual(preco.temClassePromo, true, "a célula precisa sinalizar o estado de promoção");
      assert.strictEqual(preco.atual, "R$ 49,90", "o preço vigente continua sendo o mesmo de sempre");
      assert.strictEqual(preco.dica, "De R$ 69,90 · 29% de desconto", "o preço cheio (preco_original) vai na dica da etiqueta");
      assert.strictEqual(preco.riscado, false);
      assert.deepStrictEqual(preco.ordem, ["am-num", "am-promo"], "o valor vem antes da etiqueta");
    });

    await check("31 — régua do boot: 1 /performance dos avulsos (margem + período + ABC, SEM métricas 7d) + 1 do período consolidado das famílias; detalhe e preço ao vivo leve por família", async () => {
      await waitForNode(() => chamadasPerformance.length >= 2, "o boot não fez as chamadas de performance");
      await sleep(300);
      assert.strictEqual(contar(/\/familias\/FAM-1/, 0), 1, "o pré-carregamento de FAM-1 devia ter gastado exatamente 1 chamada de detalhe");
      assert.strictEqual(contar(/\/familias\/FAM-2/, 0), 1, "o pré-carregamento de FAM-2 devia ter gastado exatamente 1 chamada de detalhe");

      assert.strictEqual(chamadasPerformance.length, 2,
        `o boot deveria disparar 2 chamadas de performance: ${JSON.stringify(chamadasPerformance)}`);

      const doAvulso = chamadasPerformance.find((c) => c.itemIds.includes("MLB-SEMUP"));
      assert.ok(doAvulso, "não achei a chamada dos itens avulsos");
      assert.deepStrictEqual(doAvulso.itemIds.slice().sort(), ["MLB-SEMUP", "MLB-SEMVAR"],
        "os dois anúncios avulsos estão visíveis como ITEM no boot");
      assert.deepStrictEqual(doAvulso.familias, []);
      assert.strictEqual(doAvulso.incluirMetricas, false, "métricas 7d saíram da lista — o boot não pode mais pedi-las");
      assert.strictEqual(doAvulso.incluirMargem, true, "margem ao vivo + preço ao vivo (precoAtual/precoOriginal) do avulso");
      assert.strictEqual(doAvulso.incluirFaturamento, true, "Vendidos/Faturamento/Lucro do período vêm na MESMA chamada");
      assert.strictEqual(doAvulso.incluirCurvaAbc, true, "a Curva ABC vem na MESMA chamada");

      const doFamilias = chamadasPerformance.find((c) => c.familias.length && !c.itemIds.length);
      assert.ok(doFamilias, "não achei a chamada do período consolidado das famílias visíveis");
      assert.deepStrictEqual(doFamilias.familias.slice().sort(), ["FAM-1", "FAM-2"],
        "as duas famílias visíveis vão na MESMA chamada — nunca uma por família");
      assert.strictEqual(doFamilias.incluirFaturamento, true);
      assert.strictEqual(doFamilias.incluirCurvaAbc, true);
      assert.strictEqual(doFamilias.incluirMargem, false, "o consolidado não gasta o Motor de Margem");
      assert.strictEqual(doFamilias.incluirMetricas, false);

      const filhos = ["MLB-A1", "MLB-A2", "MLB-A3", "MLB-A4", "MLB-B9"];
      assert.ok(!chamadasPerformance.some((c) => c.itemIds.some((id) => filhos.includes(id))),
        "filho de família FECHADA não pode ir para /performance (o Motor só roda ao expandir)");
      const aoVivo = chamadasPrecosAoVivo.reduce((t, ids) => t.concat(ids), []).sort();
      assert.deepStrictEqual(aoVivo, filhos,
        `os filhos das famílias visíveis pedem só o preço ao vivo leve, uma vez cada: ${JSON.stringify(chamadasPrecosAoVivo)}`);
    });

    await check("32 — expandir a família pinta a margem dos filhos NA HORA (snapshot do detalhe) e pede margem + período + ABC dos filhos numa chamada só", async () => {
      const antesPerformance = chamadasPerformance.length;
      const antesPedidos = pedidos.length;
      await clicar(cdp, linhaFam("FAM-1"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")} .am-mlb')`, "FAM-1 não expandiu");

      const naAbertura = await cdp.evaluate(`(function(){
        var g = document.querySelector('.am-mlb[data-item="MLB-A2"] .am-margem');
        var g1 = document.querySelector('.am-mlb[data-item="MLB-A1"] .am-margem__valor');
        return {
          margemCarregando: g.classList.contains('am-margem--carregando'),
          estadoA2: (g.querySelector('.am-margem__estado') || {}).textContent || null,
          margemA1: g1 ? g1.textContent : null,
        }; })()`);
      assert.strictEqual(naAbertura.margemCarregando, false, "margem do filho nunca passa por 'carregando'");
      assert.strictEqual(naAbertura.margemA1, "-5,0%", "margem do filho já está correta no PRIMEIRO frame da expansão");
      assert.strictEqual(naAbertura.estadoA2, "Não validado");

      assert.strictEqual(contar(/\/familias\/FAM-1/, antesPedidos), 0,
        "a família já tinha sido pré-carregada em background — expandir não pode buscar o detalhe de novo");
      await waitForNode(() => chamadasPerformance.length > antesPerformance, "expandir não pediu a performance dos filhos");
      await sleep(200);
      assert.strictEqual(chamadasPerformance.length, antesPerformance + 1, "expandir devia disparar exatamente 1 chamada nova de performance");
      const ultima = chamadasPerformance[chamadasPerformance.length - 1];
      assert.deepStrictEqual(ultima.itemIds.slice().sort(), ["MLB-A1", "MLB-A2", "MLB-A3", "MLB-A4"],
        "a chamada da expansão precisa ter exatamente os 4 filhos de FAM-1 — nem mais, nem menos");
      assert.strictEqual(ultima.incluirMargem, true, "margem ao vivo + preço ao vivo dos filhos");
      assert.strictEqual(ultima.incluirFaturamento, true, "Vendidos/Faturamento/Lucro individuais dos filhos");
      assert.strictEqual(ultima.incluirCurvaAbc, true, "Curva ABC individual dos filhos");
      // Por último de propósito: as métricas de 7 dias saíram da lista, e o
      // boot já não as pede (renderCatalogo manda incluirMetricas:false) —
      // a expansão também não pode gastar essa leitura.
      assert.strictEqual(ultima.incluirMetricas, false,
        "expandir a família ainda pede métricas 7d (incluirMetricas=1) que a lista não mostra mais — garantirPerformanceDaFamilia não passa incluirMetricas:false");
    });

    await check("33 — reabrir a MESMA família não refaz a chamada de performance (cache) e a margem continua correta", async () => {
      const antes = chamadasPerformance.length;
      await clicar(cdp, linhaFam("FAM-1")); // colapsa
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")}').hidden === true`, "não colapsou");
      await clicar(cdp, linhaFam("FAM-1")); // reabre
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")}').hidden === false`, "não reabriu");

      const margemA1 = await cdp.evaluate(`(function(){
        var v = document.querySelector('.am-mlb[data-item="MLB-A1"] .am-margem__valor');
        return v ? v.textContent : null; })()`);
      assert.strictEqual(margemA1, "-5,0%", "reabrir precisa mostrar a margem já conhecida de imediato, sem perder o valor");
      assert.strictEqual(chamadasPerformance.length, antes,
        "reabrir a mesma família gastou uma chamada de performance nova — o cache não funcionou");
    });

    await check("34 — com a margem ao vivo de TODOS os filhos, a linha do agrupador mostra a faixa (mín em cima, máx embaixo) na cor de cada ponta", async () => {
      await waitFor(cdp, `document.querySelector('${linhaFam("FAM-1")} .am-margem__valor[data-faixa="min"]')`,
        "a faixa ao vivo da família não apareceu depois de os filhos responderem");
      const r = await cdp.evaluate(`(function(){
        var c = document.querySelector('${celula(linhaFam("FAM-1"), "margem")} .am-margem');
        var v = function(f){ var e = c.querySelector('.am-margem__valor[data-faixa="' + f + '"]'); return e ? { t: e.textContent, c: e.className } : null; };
        return { min: v('min'), max: v('max'), tip: (c.querySelector('.vf-info__tip') || {}).textContent || '' }; })()`);
      // A1 -5% (LOSS), A2 sem número (UNVALIDATED, fica de fora), A3/A4 20%.
      assert.strictEqual(r.min && r.min.t, "-5,0%");
      assert.ok(/is-danger/.test(r.min.c), `o mínimo vem de um filho LOSS: ${r.min.c}`);
      assert.strictEqual(r.max && r.max.t, "20,0%");
      assert.ok(/is-success/.test(r.max.c), `o máximo vem de um filho HEALTHY: ${r.max.c}`);
      assert.ok(/calculada agora pelo Motor/.test(r.tip), `a dica diz que a faixa é a do Motor: ${r.tip}`);
    });

    await check("34b — colapsar o painel não apaga a faixa da linha do agrupador", async () => {
      await clicar(cdp, linhaFam("FAM-1"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")}').hidden === true`, "FAM-1 não colapsou");
      const valores = await cdp.evaluate(`Array.from(document.querySelectorAll('${linhaFam("FAM-1")} .am-margem__valor')).map(function(e){ return e.textContent; })`);
      assert.deepStrictEqual(valores, ["-5,0%", "20,0%"], "colapsar não pode apagar a faixa já conhecida");
      await clicar(cdp, linhaFam("FAM-1"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")}').hidden === false`, "FAM-1 não reabriu");
    });

    await check("34c — o agrupador FAM-2 (nunca expandido) não gasta o Motor com filho oculto: margem continua '—'", async () => {
      const estado = await cdp.evaluate(`(function(){
        var c = document.querySelector('${celula(linhaFam("FAM-2"), "margem")} .am-margem');
        return { texto: c.textContent.trim(), classe: c.className }; })()`);
      assert.strictEqual(estado.texto, "—");
      assert.ok(/am-margem--indisponivel/.test(estado.classe), estado.classe);
      assert.ok(!chamadasPerformance.some((c) => c.incluirMargem && c.itemIds.includes("MLB-B9")),
        "filho de família fechada não pode pedir margem ao Motor");
    });

    await check("35 — nada de NaN/Infinity/undefined vaza para a tabela", async () => {
      const texto = await cdp.evaluate("document.querySelector('.am-listagem').innerText");
      assert.ok(!/NaN|Infinity|undefined/.test(texto), "NaN/Infinity/undefined vazou para a tela");
    });

    await check("36 — margem sem número (UNVALIDATED): rótulo REAL do Motor (mesmo vocabulário de marginStatus.js LABELS)", async () => {
      // O snapshot só grava o CÓDIGO do status (margemProjetadaStatus), nunca
      // o motivo detalhado (statusReasons não existe na tabela) — a razão
      // específica ("Variáveis obrigatórias ausentes: custo.") não está mais
      // disponível aqui, só a categoria (rótulo). Simplificação intencional
      // (PASSO "não fazer redesign") — o texto real do Motor continua vindo
      // da MESMA fonte canônica (LABELS), só sem o detalhe extra.
      const estado = await cdp.evaluate(`(function(){
        var c = document.querySelector('.am-mlb[data-item="MLB-A2"] .am-margem');
        var e = c.querySelector('.am-margem__estado');
        return { texto: e ? e.textContent : null,
                 temValor: Boolean(c.querySelector('.am-margem__valor')) }; })()`);
      assert.strictEqual(estado.texto, "Não validado", "o texto tem de ser o rótulo real do Motor (LABELS.UNVALIDATED)");
      assert.strictEqual(estado.temValor, false, "sem margem computável não pode inventar número");
    });

    await check("37 — margem negativa usa cor de risco; a dica diz de onde veio o número (Motor, preço atual)", async () => {
      const estado = await cdp.evaluate(`(function(){
        var c = document.querySelector('.am-mlb[data-item="MLB-A1"] .am-margem');
        var v = c.querySelector('.am-margem__valor');
        return { texto: v ? v.textContent : null, classe: v ? v.className : null,
                 temDot: Boolean(c.querySelector('.vf-info-dot')),
                 tipTexto: (c.querySelector('.vf-info__tip') || {}).textContent || null }; })()`);
      assert.strictEqual(estado.texto, "-5,0%");
      assert.ok(/is-danger/.test(estado.classe), `prejuízo tem de usar a cor de risco: ${estado.classe}`);
      assert.strictEqual(estado.temDot, true, "precisa existir o selo discreto de explicação (vf-info-dot)");
      assert.match(estado.tipTexto || "", /Motor/, "a dica explica que a margem é a calculada pelo Motor");
      assert.match(estado.tipTexto || "", /preço atual/, "…no preço atual do Mercado Livre");
      assert.ok(!/realizada/i.test(estado.tipTexto || ""), "nunca 'realizada' nesta tela");
    });

    await check("38 — filho SEM snapshot (job de margem projetada nunca rodou): '—' direto, nunca inventa margem, nunca chama /performance/Motor pra decidir isso", async () => {
      // MLB-B9 (único filho de FAM-2) não tem margemProjetadaStatus/Percent
      // no fixture (ver DETALHE_CONTA_42) — mesmo contrato de ausência real
      // do backend (SEM linha no snapshot). O conceito antigo de
      // "margemIndisponivel no nível de CONTEXTO" (Base MELI não vinculada,
      // vindo de /performance) não existe mais para a célula da listagem —
      // ela é 100% snapshot agora; esse cenário de contexto continua coberto
      // no MODAL (Composição da margem, que segue usando /performance).
      const antesPerformance = chamadasPerformance.length;
      // Lê a célula no PRIMEIRO quadro em que a linha aparece (antes de a
      // margem ao vivo do /performance chegar e assumir — ver 39a).
      await cdp.evaluate(`(function(){
        window.__b9 = null;
        var ler = function(){
          var c = document.querySelector('.am-mlb[data-item="MLB-B9"] .am-margem');
          if (!c || window.__b9) return;
          window.__b9 = {
            texto: c.textContent.trim(),
            carregando: c.classList.contains('am-margem--carregando'),
            temValor: Boolean(c.querySelector('.am-margem__valor')),
            temEstado: Boolean(c.querySelector('.am-margem__estado')),
          };
        };
        new MutationObserver(ler).observe(document.getElementById('am-catalogo-container'), { childList: true, subtree: true });
      })()`);
      await clicar(cdp, linhaFam("FAM-2"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-2")} .am-mlb') && window.__b9`, "FAM-2 não expandiu");
      const estado = await cdp.evaluate("window.__b9");
      const estadoAntigo = await cdp.evaluate(`(function(){
        var c = document.querySelector('.am-mlb[data-item="MLB-B9"] .am-margem');
        return {
          texto: c.textContent.trim(),
          carregando: c.classList.contains('am-margem--carregando'),
          temValor: Boolean(c.querySelector('.am-margem__valor')),
          temEstado: Boolean(c.querySelector('.am-margem__estado')),
        }; })()`);
      assert.strictEqual(estado.texto, "—", "sem snapshot: travessão simples, nunca 0%, nunca um rótulo inventado");
      assert.strictEqual(estado.carregando, false, "nunca fica 'carregando' — não há nada assíncrono pra esperar");
      assert.strictEqual(estado.temValor, false);
      assert.strictEqual(estado.temEstado, false, "sem status algum (snapshot ausente) não usa nem o selo de estado — só o travessão simples");
      // A chamada de expansão de sempre ainda acontece (faturamento/Curva
      // ABC + preço ao vivo) — só a CÉLULA de margem é que nunca depende
      // dela: MLB-B9 já mostrou "—" acima, ANTES desta chamada resolver.
      assert.ok(chamadasPerformance.length > antesPerformance, "a expansão de verdade ainda pede faturamento/Curva ABC/preço ao vivo dos filhos");
      // Fecha para não contaminar o próximo bloco.
      await clicar(cdp, linhaFam("FAM-2"));
      await waitFor(cdp, `document.querySelector('${painelFam("FAM-2")}').hidden === true`, "FAM-2 não colapsou");
    });

    const lerPreco = (linhaSel) => cdp.evaluate(`(function(){
      var c = document.querySelector(${JSON.stringify(linhaSel)} + ' > .am-c--preco .am-preco');
      if (!c) return null;
      var n = c.querySelector('.am-num'), p = c.querySelector('.am-promo');
      return { promo: c.classList.contains('am-preco--promo'), valor: n ? n.textContent.trim() : null,
               dica: p ? p.getAttribute('data-dica') : null, texto: c.textContent.trim() }; })()`);

    await check("38b — precoAtual (ao vivo, do Motor) troca o valor da célula sem perder a promoção", async () => {
      performanceHandler = (ids) => {
        const margem = {};
        ids.forEach((id) => {
          margem[id] = Object.assign(
            {},
            MARGEM_FIXTURE[id] || { origem: "projected", margin: 0.2, marginPercent: 20, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [] },
            id === "MLB-SEMUP" ? { precoAtual: 44.9, precoOriginal: 69.9 } : {}
          );
        });
        return { ok: true, metricas7d: {}, margem, margemIndisponivel: null };
      };
      try {
        await recarregar();
        await waitFor(cdp, `(function(){
          var el = document.querySelector('.am-row[data-item="MLB-SEMUP"] .am-c--preco .am-num');
          return el && /44,90/.test(el.textContent); })()`, "o preço 'atual' não atualizou ao vivo (precoAtual do Motor)");
        const p = await lerPreco('.am-row[data-item="MLB-SEMUP"]');
        assert.strictEqual(p.valor, "R$ 44,90", "o valor precisa refletir precoAtual (ao vivo), não o sincronizado (R$ 49,90)");
        assert.strictEqual(p.promo, true, "a promoção não pode sumir quando o preço ao vivo chega");
        assert.strictEqual(p.dica, "De R$ 69,90 · 36% de desconto", "o desconto é recalculado sobre o preço ao vivo");
      } finally {
        performanceHandler = null;
      }
    });

    await check("38c — precoOriginal (ao vivo, do Motor) FAZ NASCER a promoção num filho que NÃO tinha promoção na sincronização", async () => {
      performanceHandler = (ids) => {
        const margem = {};
        ids.forEach((id) => {
          margem[id] = Object.assign(
            {},
            MARGEM_FIXTURE[id] || { origem: "projected", margin: 0.2, marginPercent: 20, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [] },
            id === "MLB-A2" ? { precoAtual: 79.9, precoOriginal: 99.9 } : {}
          );
        });
        return { ok: true, metricas7d: {}, margem, margemIndisponivel: null };
      };
      try {
        await recarregar();
        await waitFor(cdp, `document.querySelector('${linhaFam("FAM-1")}')`, "a família não apareceu");
        await clicar(cdp, linhaFam("FAM-1"));
        await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")} .am-mlb')`, "FAM-1 não expandiu");
        await waitFor(cdp, `!!document.querySelector('.am-mlb[data-item="MLB-A2"] .am-c--preco .am-preco--promo')`,
          "a filha MLB-A2 não ganhou a promoção ao vivo");
        const p = await lerPreco('.am-mlb[data-item="MLB-A2"]');
        assert.strictEqual(p.valor, "R$ 79,90");
        assert.strictEqual(p.dica, "De R$ 99,90 · 20% de desconto", "o preço cheio ao vivo (sale_price.regular_amount) vai na dica");
      } finally {
        performanceHandler = null;
      }
    });

    await check("38d — precoOriginal ausente ao vivo APAGA a promoção que só existia no snapshot da sincronização", async () => {
      performanceHandler = (ids) => {
        const margem = {};
        ids.forEach((id) => {
          margem[id] = Object.assign(
            {},
            MARGEM_FIXTURE[id] || { origem: "projected", margin: 0.2, marginPercent: 20, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [] },
            id === "MLB-SEMUP" ? { precoAtual: 49.9, precoOriginal: null } : {}
          );
        });
        return { ok: true, metricas7d: {}, margem, margemIndisponivel: null };
      };
      try {
        await recarregar();
        await waitFor(cdp, `(function(){
          var c = document.querySelector('.am-row[data-item="MLB-SEMUP"] .am-c--preco .am-preco');
          return c && !c.classList.contains('am-preco--promo'); })()`,
          "a promoção do snapshot não sumiu quando o Motor deixou de confirmá-la");
        const p = await lerPreco('.am-row[data-item="MLB-SEMUP"]');
        assert.strictEqual(p.dica, null, "sem regular_amount ao vivo, a etiqueta não pode continuar vindo só do snapshot");
        assert.strictEqual(p.texto, "R$ 49,90");
      } finally {
        performanceHandler = null;
      }
    });

    await check("38e — precoOriginal ao vivo IGUAL ao precoAtual não é promoção: só o preço, sem etiqueta", async () => {
      performanceHandler = (ids) => {
        const margem = {};
        ids.forEach((id) => {
          margem[id] = Object.assign(
            {},
            MARGEM_FIXTURE[id] || { origem: "projected", margin: 0.2, marginPercent: 20, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [] },
            id === "MLB-SEMUP" ? { precoAtual: 98, precoOriginal: 98 } : {}
          );
        });
        return { ok: true, metricas7d: {}, margem, margemIndisponivel: null };
      };
      try {
        await recarregar();
        await waitFor(cdp, `(function(){
          var el = document.querySelector('.am-row[data-item="MLB-SEMUP"] .am-c--preco');
          return el && /98,00/.test(el.textContent); })()`, "o preço 'atual' não atualizou ao vivo");
        const p = await lerPreco('.am-row[data-item="MLB-SEMUP"]');
        assert.strictEqual(p.promo, false, "precoOriginal igual ao atual não é promoção");
        assert.strictEqual(p.dica, null);
        assert.strictEqual(p.texto, "R$ 98,00");
      } finally {
        performanceHandler = null;
      }
    });

    await check("38f — variação legada: cheio riscado (variation.price) + vigente em destaque (preço ao vivo do anúncio), MESMO componente visual da linha principal", async () => {
      // Investigação confirmou: o ML não documenta sale_price/promoção por
      // variação (só por ANÚNCIO). A origem dos dados não mudou — só a
      // apresentação: agora usa o MESMO par "cheio riscado / atual em
      // destaque" da linha principal (ver celulaPrecoHtml), com
      // variation.price sempre no papel de "cheio" e o preço ao vivo do
      // anúncio sempre no papel de "atual" — nunca o contrário.
      performanceHandler = (ids) => {
        const margem = {};
        ids.forEach((id) => {
          margem[id] = Object.assign(
            {},
            MARGEM_FIXTURE[id] || { origem: "projected", margin: 0.2, marginPercent: 20, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [] },
            id === "MLB-SEMUP" ? { precoAtual: 89.9, precoOriginal: 99.9 } : {}
          );
        });
        return { ok: true, metricas7d: {}, margem, margemIndisponivel: null };
      };
      // variation.price precisa ser MAIOR que o preço ao vivo do anúncio
      // (89.9) para o par riscado/destaque nascer — replica o exemplo pedido
      // (R$ 99,00 riscado / R$ 89,90 em destaque), sem mexer no fixture
      // compartilhado por 7c/7d/7f/7h (que dependem de price 49.9).
      variacoesLegadoHandler = () => VARIACOES_LEGADO_MLB_SEMUP.map((v) => Object.assign({}, v, { price: 99.9 }));
      try {
        pedidos.length = 0;
        chamadasVariacoesLegado = [];
        await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/anuncios-meli.html?cliente=n97&conta=42` });
        await waitFor(cdp, "document.querySelector('.am-row[data-item]')", "a lista não recarregou");
        // Confirma que a promoção do ANÚNCIO (linha-mãe) já chegou antes de
        // expandir — senão a variação não teria de onde tirar o "atual".
        await waitFor(cdp, `(function(){
          var el = document.querySelector('.am-row[data-item="MLB-SEMUP"] .am-c--preco .am-num');
          return el && /89,90/.test(el.textContent);
        })()`, "a promoção do anúncio não chegou na linha-mãe antes da expansão");

        await clicar(cdp, '.am-row[data-item="MLB-SEMUP"] .am-row__variacoes-toggle');
        await waitFor(cdp, `document.querySelector('.am-row[data-item="MLB-SEMUP"] + .am-grupo-painel .am-mlb--variacao-legado')`,
          "o painel de variações legadas não carregou");

        const estado = await cdp.evaluate(`(function(){
          var linhas = Array.from(document.querySelectorAll('.am-row[data-item="MLB-SEMUP"] + .am-grupo-painel .am-mlb--variacao-legado'));
          return linhas.map(function (l) {
            var cel = l.querySelector('.am-mlb__preco');
            var original = cel.querySelector('.am-mlb__preco-original');
            var atual = cel.querySelector('.am-mlb__preco-atual');
            var img = l.querySelector('.am-foto--variacao img');
            return {
              temPromo: cel.classList.contains('am-mlb__preco--promo'),
              cheioRiscado: original ? original.textContent.trim() : null,
              atualDestaque: atual ? atual.textContent.trim() : null,
              thumbSrc: img ? img.getAttribute('src') : null,
            };
          }); })()`);

        assert.strictEqual(estado.length, 2, "o fixture continua com 2 variações");
        estado.forEach(function (linha, i) {
          assert.strictEqual(linha.temPromo, true, `variação ${i}: precisa ganhar a classe --promo (mesmo componente da linha principal)`);
          assert.strictEqual(linha.cheioRiscado, "R$ 99,90",
            `variação ${i}: o valor riscado precisa ser o PRÓPRIO da variação (variation.price), nunca um preço inventado`);
          assert.strictEqual(linha.atualDestaque, "R$ 89,90",
            `variação ${i}: o valor em destaque precisa ser o preço ao vivo do ANÚNCIO, nunca um sale_price fabricado por variação`);
          assert.strictEqual(linha.thumbSrc, "https://http2.mlstatic.com/D_preto-O.jpg",
            `variação ${i}: a melhoria de preço não pode ter quebrado a imagem da variação`);
        });
      } finally {
        performanceHandler = null;
        variacoesLegadoHandler = null;
      }
    });

    await check("38g — variação com inventory_id nasce BLOQUEADA (sem botão, motivo visível de cara); a livre continua editável", async () => {
      // O contrato vem PRONTO do backend (podeEditarEstoque/motivoBloqueio) —
      // esta tela nunca decide sozinha se inventory_id bloqueia. A variação
      // 15092589430 ganha inventory_id só nesta checagem (via
      // variacoesLegadoHandler, sem mexer no fixture compartilhado por
      // 7c/7d/7f/7h); a 15092589431 continua livre.
      variacoesLegadoHandler = () => VARIACOES_LEGADO_MLB_SEMUP.map((v) =>
        v.id === 15092589430 ? Object.assign({}, v, { inventory_id: "INV-BLOQ-1" }) : v
      );
      try {
        pedidos.length = 0;
        chamadasVariacoesLegado = [];
        await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/anuncios-meli.html?cliente=n97&conta=42` });
        await waitFor(cdp, "document.querySelector('.am-row[data-item]')", "a lista não recarregou");

        await clicar(cdp, '.am-row[data-item="MLB-SEMUP"] .am-row__variacoes-toggle');
        await waitFor(cdp, `document.querySelector('.am-row[data-item="MLB-SEMUP"] + .am-grupo-painel .am-mlb--variacao-legado')`,
          "o painel de variações legadas não carregou");

        const estado = await cdp.evaluate(`(function(){
          var linhas = Array.from(document.querySelectorAll('.am-row[data-item="MLB-SEMUP"] + .am-grupo-painel .am-mlb--variacao-legado'));
          return linhas.map(function (l) {
            var cel = l.querySelector('.am-estoque');
            var valorEl = cel.querySelector('.am-estoque__valor') || cel.querySelector('.am-estoque__btn');
            return {
              bloqueada: cel.classList.contains('am-estoque--bloqueado'),
              temBotao: Boolean(cel.querySelector('.am-estoque__btn')),
              temInfoDot: Boolean(cel.querySelector('.vf-info-dot')),
              titulo: cel.getAttribute('title') || '',
              valor: valorEl ? valorEl.textContent.trim() : '',
            };
          }); })()`);

        assert.strictEqual(estado.length, 2, "o fixture continua com 2 variações");
        // 15092589430 é a PRIMEIRA linha (mesma ordem do fixture) e a que
        // ganhou inventory_id nesta checagem.
        assert.strictEqual(estado[0].bloqueada, true, "variação com inventory_id precisa nascer bloqueada, sem esperar clique");
        assert.strictEqual(estado[0].temBotao, false, "bloqueada não pode ter botão de editar");
        assert.strictEqual(estado[0].temInfoDot, true, "o motivo do bloqueio precisa estar visível, não escondido");
        assert.match(estado[0].titulo, /gerenciado externamente/i, `o motivo do ML não pode ser escondido: "${estado[0].titulo}"`);
        assert.strictEqual(estado[0].valor, "2", "o valor do estoque continua visível mesmo bloqueada");

        assert.strictEqual(estado[1].bloqueada, false, "variação sem inventory_id continua editável");
        assert.strictEqual(estado[1].temBotao, true, "editável precisa ter o botão de sempre");
        assert.strictEqual(estado[1].temInfoDot, false, "editável não ganha selo de bloqueio");

        // Clicar na variação editável ainda abre o editor normalmente —
        // a mudança não pode ter quebrado o caminho que já funcionava.
        const celEditavel = '.am-row[data-item="MLB-SEMUP"] + .am-grupo-painel .am-mlb--variacao-legado[data-variacao="15092589431"] .am-estoque';
        await clicar(cdp, `${celEditavel} .am-estoque__btn`);
        await waitFor(cdp, `document.querySelector('${celEditavel} .am-estoque__input')`,
          "a variação livre deveria continuar abrindo o editor normalmente");
      } finally {
        variacoesLegadoHandler = null;
      }
    });

    /* ── 39a-c: ordenação GLOBAL e a célula de Margem ────────────────────── */
    // Ordenar é clicar no cabeçalho (molde do Lucratto); o critério é GLOBAL
    // (ordenarPor em /anuncios-meli/familias). A ordem por margem usa o
    // SNAPSHOT de margem projetada; a CÉLULA nasce com esse mesmo snapshot e
    // é trocada pela margem AO VIVO do Motor quando /performance responde
    // (caso Red Fish, ver margemAoVivoHtml) — com a dica dizendo qual valor a
    // ordenação usou.
    const semMargemAoVivo = () => ({ ok: true, metricas7d: {}, margem: {}, margemIndisponivel: null,
      faturamento: null, unidadesVendidas: null, curvaAbc: null, margemPorFamilia: null });

    await check("39a — margem_desc (GLOBAL): a ordem e o primeiro frame da célula vêm do snapshot; a margem ao vivo assume depois, com a dica do valor que ordenou", async () => {
      await recarregar();
      chamadasPerformance.length = 0;
      chamadasFamilias.length = 0;
      ordenarPorGlobalHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        ordenacaoAplicada: true, ordenacaoIndisponivel: null,
        anuncios: [
          { tipo: "item", item_id: "MLB-MARG-A", key: "item:MLB-MARG-A", titulo: "Item A", status: "active",
            margemProjetadaPercent: 18.4, margemProjetadaComputable: true, margemProjetadaStatus: "HEALTHY",
            margemProjetadaCalculadaEm: "2026-09-27T08:00:00Z", cover: { thumbnail: null } },
          { tipo: "item", item_id: "MLB-MARG-B", key: "item:MLB-MARG-B", titulo: "Item B", status: "active",
            margemProjetadaPercent: 9, margemProjetadaComputable: true, margemProjetadaStatus: "HEALTHY",
            margemProjetadaCalculadaEm: "2026-09-27T08:00:00Z", cover: { thumbnail: null } },
        ],
        paginacao: { page: 1, limit: 20, total: 2, totalPaginas: 1 },
      });
      performanceHandler = () => ({
        ok: true, metricas7d: {}, margemIndisponivel: null,
        margem: {
          "MLB-MARG-A": { origem: "projected", marginPercent: 21.1, profit: 1, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [] },
          "MLB-MARG-B": { origem: "projected", marginPercent: 5, profit: 2, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [] },
        },
        faturamento: null, unidadesVendidas: null, curvaAbc: null, margemPorFamilia: null,
      });
      atrasoPerformance = 400;
      try {
        await ordenarPorColuna(cdp, "margem");
        await waitFor(cdp, `(function(){
          var r = document.querySelector('.am-listagem > .am-row');
          return r && r.getAttribute('data-item') === 'MLB-MARG-A'; })()`,
          "MLB-MARG-A (18,4%) deveria vir primeiro — é o valor do snapshot que decidiu a ordem");
        const ordem = await cdp.evaluate(`Array.from(document.querySelectorAll('.am-listagem > .am-row')).map(function(r){
          return r.getAttribute('data-item') || r.getAttribute('data-familia'); })`);
        assert.deepStrictEqual(ordem, ["MLB-MARG-A", "MLB-MARG-B"], `ordem esperada pelo snapshot (18,4% > 9%): ${JSON.stringify(ordem)}`);
        const primeiro = await cdp.evaluate(`['A', 'B'].map(function(x){
          return document.querySelector('.am-row[data-item="MLB-MARG-' + x + '"] .am-margem__valor').textContent.trim(); })`);
        assert.deepStrictEqual(primeiro, ["18,4%", "9,0%"], "o primeiro frame mostra o snapshot, sem esperar /performance");
        const cab = await cdp.evaluate(`(function(){
          var c = document.querySelector('.am-listagem__head > .am-c--margem');
          return { sort: c.getAttribute('aria-sort'), texto: c.textContent.trim() }; })()`);
        assert.deepStrictEqual(cab, { sort: "descending", texto: "Margem atual↓" });

        atrasoPerformance = 0;
        await waitFor(cdp, `(function(){
          var v = document.querySelector('.am-row[data-item="MLB-MARG-A"] .am-margem__valor');
          return v && v.textContent.trim() === '21,1%'; })()`, "a margem ao vivo do Motor não assumiu a célula");
        const depois = await cdp.evaluate(`(function(){
          var r = document.querySelector('.am-row[data-item="MLB-MARG-A"]');
          return { tip: (r.querySelector('.am-c--margem .vf-info__tip') || {}).textContent || '',
                   ordem: Array.from(document.querySelectorAll('.am-listagem > .am-row')).map(function(l){ return l.getAttribute('data-item'); }) }; })()`);
        assert.ok(depois.tip.includes("dava 18,4% — é ele que a ordenação por margem usa"),
          `a dica precisa dizer qual valor ordenou a lista: ${depois.tip}`);
        assert.deepStrictEqual(depois.ordem, ["MLB-MARG-A", "MLB-MARG-B"], "a margem ao vivo nunca reordena a página localmente");
        assert.ok(chamadasFamilias.some((c) => c.ordenarPor === "margem_desc"), "a chamada de listagem precisa levar ordenarPor=margem_desc");
      } finally {
        ordenarPorGlobalHandler = null;
        performanceHandler = null;
        atrasoPerformance = 0;
      }
    });

    await check("39a2 — família mostra a FAIXA (mín EM CIMA, máx EMBAIXO) de margem projetada que vem pronta na listagem", async () => {
      listagemPadraoHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        anuncios: [
          { tipo: "familia", key: "fam:FAM-1", family_id: "FAM-1", family_name: "Camiseta Dry Fit Masculina",
            titulo: "Camiseta Dry Fit Masculina", margemProjetadaPercent: null, margemProjetadaProfit: 999,
            margemProjetadaComputable: false, margemProjetadaMinPercent: 12.5, margemProjetadaMaxPercent: 34.8,
            margemProjetadaMediaPercent: 23.65, cover: { thumbnail: null } },
          { tipo: "item", item_id: "MLB-MARG-C", key: "item:MLB-MARG-C", titulo: "Item C", status: "active",
            margemProjetadaPercent: 30, margemProjetadaComputable: true, margemProjetadaStatus: "HEALTHY", cover: { thumbnail: null } },
        ],
        paginacao: { page: 1, limit: 20, total: 2, totalPaginas: 1 },
      });
      performanceHandler = semMargemAoVivo;
      try {
        pedidos.length = 0;
        await recarregar();
        await waitFor(cdp, `document.querySelector('${linhaFam("FAM-1")} .am-margem__valor')`, "a faixa da família não renderizou");
        // O detalhe da família é lido em background (preço/seleção/canal) —
        // ele não pode trocar a faixa do snapshot (os filhos não têm margem
        // ao vivo enquanto a família está fechada).
        await waitForNode(() => contar(/\/familias\/FAM-1/, 0) >= 1, "o detalhe em background não foi lido");
        await sleep(200);
        const estado = await cdp.evaluate(`(function(){
          var itemC = document.querySelector('.am-row[data-item="MLB-MARG-C"] .am-margem__valor');
          var famMin = document.querySelector('${linhaFam("FAM-1")} .am-margem__valor[data-faixa="min"]');
          var famMax = document.querySelector('${linhaFam("FAM-1")} .am-margem__valor[data-faixa="max"]');
          var famCelula = document.querySelector('${linhaFam("FAM-1")} .am-margem');
          var csMin = famMin ? getComputedStyle(famMin) : null;
          var csMax = famMax ? getComputedStyle(famMax) : null;
          return {
            minTexto: famMin ? famMin.textContent.trim() : null,
            maxTexto: famMax ? famMax.textContent.trim() : null,
            minAntesDeMax: !!(famMin && famMax && (famMin.compareDocumentPosition(famMax) & Node.DOCUMENT_POSITION_FOLLOWING)),
            duasLinhas: famCelula.querySelectorAll('.am-margem__valor').length === 2,
            mesmaClasse: !!(famMin && famMax && famMin.className.replace('is-neutral','') === famMax.className.replace('is-neutral','')),
            mesmoTamanho: !!(csMin && csMax && csMin.fontSize === csMax.fontSize),
            mesmoPeso: !!(csMin && csMax && csMin.fontWeight === csMax.fontWeight),
            mesmaCor: !!(csMin && csMax && csMin.color === csMax.color),
            semLegado: !famCelula.querySelector('.am-margem__min'),
            semLucroInventado: famCelula.textContent.indexOf('999') === -1,
            itemCTexto: itemC ? itemC.textContent.trim() : null,
          }; })()`);
        assert.strictEqual(estado.minTexto, "12,5%", "linha de CIMA é o MÍNIMO — nunca o máximo");
        assert.strictEqual(estado.maxTexto, "34,8%", "linha de BAIXO é o MÁXIMO — nunca o mínimo");
        assert.ok(estado.mesmaClasse, "mínimo e máximo usam a MESMA classe visual — nenhum é valor secundário");
        assert.ok(estado.mesmoTamanho, "mínimo e máximo com o MESMO tamanho de fonte");
        assert.ok(estado.mesmoPeso, "mínimo e máximo com o MESMO peso");
        assert.ok(estado.mesmaCor, "mínimo não pode ficar apagado (cor diferente) como preço riscado");
        assert.ok(estado.semLegado, "o estilo antigo .am-margem__min (menor/apagado) não pode voltar");
        assert.ok(estado.minAntesDeMax, "mínimo precisa estar ANTES do máximo no DOM (linha de cima)");
        assert.ok(estado.duasLinhas, "faixa real renderiza DUAS linhas empilhadas, nunca 'min – max' numa string só");
        assert.ok(estado.semLucroInventado, "margemProjetadaProfit da família (999) nunca aparece como número");
        assert.strictEqual(estado.itemCTexto, "30,0%", "item avulso ao lado continua mostrando o próprio valor do snapshot");
      } finally {
        listagemPadraoHandler = null;
        performanceHandler = null;
      }
    });

    await check("39a2b — faixa da família usa a cor do status do Motor de cada ponta, igual à célula do item", async () => {
      listagemPadraoHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        anuncios: [
          { tipo: "familia", key: "fam:FAM-COR", family_id: "FAM-COR", family_name: "Camiseta Pesca",
            titulo: "Camiseta Pesca", margemProjetadaPercent: null, margemProjetadaComputable: false,
            margemProjetadaMinPercent: 4.2, margemProjetadaMaxPercent: 23.8,
            margemProjetadaMinStatus: "LOW_MARGIN", margemProjetadaMaxStatus: "HEALTHY",
            margemProjetadaMinProfit: -1.5, margemProjetadaMaxProfit: 14.26, cover: { thumbnail: null } },
          { tipo: "familia", key: "fam:FAM-UNI", family_id: "FAM-UNI", family_name: "Kit Camisetas",
            titulo: "Kit Camisetas", margemProjetadaPercent: null, margemProjetadaComputable: false,
            margemProjetadaMinPercent: 23.8, margemProjetadaMaxPercent: 23.8,
            margemProjetadaMinStatus: "HEALTHY", margemProjetadaMaxStatus: "HEALTHY", cover: { thumbnail: null } },
          { tipo: "item", item_id: "MLB-COR-I", key: "item:MLB-COR-I", titulo: "Item avulso", status: "active",
            margemProjetadaPercent: 23.6, margemProjetadaComputable: true, margemProjetadaStatus: "HEALTHY",
            margemProjetadaProfit: 28.3, cover: { thumbnail: null } },
        ],
        paginacao: { page: 1, limit: 20, total: 3, totalPaginas: 1 },
      });
      performanceHandler = semMargemAoVivo;
      try {
        await recarregar();
        await waitFor(cdp, `document.querySelector('${linhaFam("FAM-UNI")}')`, "a linha da família não renderizou");
        const estado = await cdp.evaluate(`(function(){
          var min = document.querySelector('${linhaFam("FAM-COR")} .am-margem__valor[data-faixa="min"]');
          var max = document.querySelector('${linhaFam("FAM-COR")} .am-margem__valor[data-faixa="max"]');
          var uni = document.querySelector('${linhaFam("FAM-UNI")} .am-margem__valor[data-faixa="unico"]');
          var item = document.querySelector('.am-row[data-item="MLB-COR-I"] .am-margem__valor');
          return {
            minWarning: !!(min && min.classList.contains('is-warning')),
            maxSuccess: !!(max && max.classList.contains('is-success')),
            uniSuccess: !!(uni && uni.classList.contains('is-success')),
            mesmaCorDoItem: !!(uni && item && getComputedStyle(uni).color === getComputedStyle(item).color),
            lucroItem: (function(){ var l = document.querySelector('.am-row[data-item="MLB-COR-I"] .am-margem__lucro'); return l ? { t: l.textContent.trim(), ok: l.classList.contains('is-success') } : null; })(),
            lucroMin: (function(){ var l = min && min.parentElement.querySelector('.am-margem__lucro'); return l ? { t: l.textContent.trim(), ok: l.classList.contains('is-warning') } : null; })(),
            lucroMax: (function(){ var l = max && max.parentElement.querySelector('.am-margem__lucro'); return l ? { t: l.textContent.trim(), ok: l.classList.contains('is-success') } : null; })(),
            lucroUniAusente: !(uni && uni.parentElement.querySelector('.am-margem__lucro')),
          }; })()`);
        assert.ok(estado.minWarning, "mínimo vindo de filho LOW_MARGIN usa a cor de margem baixa");
        assert.ok(estado.maxSuccess, "máximo vindo de filho HEALTHY usa a cor de saudável");
        assert.ok(estado.uniSuccess, "faixa de um ponto só também ganha a cor do status");
        assert.ok(estado.mesmaCorDoItem, "família saudável e item avulso saudável têm a MESMA cor");
        assert.deepStrictEqual(estado.lucroItem, { t: "R$ 28,30/un", ok: true }, "item mostra o lucro por unidade embaixo do %, na mesma cor");
        assert.deepStrictEqual(estado.lucroMin, { t: "−R$ 1,50/un", ok: true }, "ponta mínima mostra o lucro do filho dela (negativo com sinal de menos), na cor dela");
        assert.deepStrictEqual(estado.lucroMax, { t: "R$ 14,26/un", ok: true }, "ponta máxima mostra o lucro do filho dela");
        assert.ok(estado.lucroUniAusente, "sem profit no snapshot não inventa lucro (nunca R$ 0,00)");
      } finally {
        listagemPadraoHandler = null;
        performanceHandler = null;
      }
    });

    await check("39a3 — família sem NENHUM filho computável (min/max ausentes) continua '—', nunca inventa faixa", async () => {
      listagemPadraoHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        anuncios: [
          { tipo: "familia", key: "fam:FAM-1", family_id: "FAM-1", family_name: "Camiseta Dry Fit Masculina",
            titulo: "Camiseta Dry Fit Masculina", margemProjetadaPercent: null, margemProjetadaProfit: null,
            margemProjetadaComputable: false, margemProjetadaMinPercent: null, margemProjetadaMaxPercent: null,
            margemProjetadaMediaPercent: null, cover: { thumbnail: null } },
          { tipo: "item", item_id: "MLB-MARG-D", key: "item:MLB-MARG-D", titulo: "Item D", status: "active",
            margemProjetadaPercent: 9, margemProjetadaComputable: true, margemProjetadaStatus: "HEALTHY", cover: { thumbnail: null } },
        ],
        paginacao: { page: 1, limit: 20, total: 2, totalPaginas: 1 },
      });
      performanceHandler = semMargemAoVivo;
      try {
        await recarregar();
        await waitFor(cdp, `document.querySelector('${linhaFam("FAM-1")}')`, "a linha da família não renderizou");
        const texto = await cdp.evaluate(`document.querySelector('${linhaFam("FAM-1")} .am-margem').textContent.trim()`);
        assert.strictEqual(texto, "—", "sem nenhum filho computável (min/max null) a família continua '—', nunca uma faixa inventada");
      } finally {
        listagemPadraoHandler = null;
        performanceHandler = null;
      }
    });

    await check("39a4 — família com min===max (1 único filho computável) mostra o valor ÚNICO, nunca 'X% – X%'", async () => {
      listagemPadraoHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        anuncios: [
          { tipo: "familia", key: "fam:FAM-1", family_id: "FAM-1", family_name: "Camiseta Dry Fit Masculina",
            titulo: "Camiseta Dry Fit Masculina", margemProjetadaPercent: null, margemProjetadaProfit: 2,
            margemProjetadaComputable: false, margemProjetadaMinPercent: 18, margemProjetadaMaxPercent: 18,
            margemProjetadaMediaPercent: 18, cover: { thumbnail: null } },
          { tipo: "item", item_id: "MLB-MARG-E", key: "item:MLB-MARG-E", titulo: "Item E", status: "active",
            margemProjetadaPercent: 5, margemProjetadaComputable: true, margemProjetadaStatus: "HEALTHY", cover: { thumbnail: null } },
        ],
        paginacao: { page: 1, limit: 20, total: 2, totalPaginas: 1 },
      });
      performanceHandler = semMargemAoVivo;
      try {
        await recarregar();
        await waitFor(cdp, `document.querySelector('${linhaFam("FAM-1")}')`, "a linha da família não renderizou");
        const estado = await cdp.evaluate(`(function(){
          var vs = document.querySelectorAll('${linhaFam("FAM-1")} .am-margem__valor');
          return { texto: vs.length ? vs[0].textContent.trim() : null, temLinhaMin: vs.length !== 1 }; })()`);
        assert.strictEqual(estado.texto, "18,0%", "min===max (18/18): mostra o valor único, NUNCA '18,0% – 18,0%'");
        assert.strictEqual(estado.temLinhaMin, false, "min===max: NÃO duplica em duas linhas iguais");
      } finally {
        listagemPadraoHandler = null;
        performanceHandler = null;
      }
    });

    await check("39a5 — ordenação PADRÃO: coluna Margem já renderiza item E faixa da família; a dica diz o horário do cálculo do snapshot", async () => {
      chamadasFamilias.length = 0;
      const calcFam = "2026-09-28T06:34:00Z";
      const calcItem = "2026-09-28T06:30:00Z";
      listagemPadraoHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        anuncios: [
          { tipo: "familia", key: "fam:FAM-1", family_id: "FAM-1", family_name: "Camiseta Dry Fit Masculina",
            titulo: "Camiseta Dry Fit Masculina", margemProjetadaPercent: null, margemProjetadaProfit: 31,
            margemProjetadaComputable: false, margemProjetadaMinPercent: 24.4, margemProjetadaMaxPercent: 35.5,
            margemProjetadaMediaPercent: 29.95, margemProjetadaCalculadaEm: calcFam, cover: { thumbnail: null } },
          { tipo: "item", item_id: "MLB-PAD-1", key: "item:MLB-PAD-1", titulo: "Item Padrão", status: "active",
            margemProjetadaPercent: 17.2, margemProjetadaComputable: true, margemProjetadaStatus: "HEALTHY",
            margemProjetadaCalculadaEm: calcItem, cover: { thumbnail: null } },
        ],
        paginacao: { page: 1, limit: 20, total: 2, totalPaginas: 1 },
      });
      performanceHandler = semMargemAoVivo;
      try {
        await recarregar();
        await waitFor(cdp, `document.querySelector('.am-row[data-item="MLB-PAD-1"]')`, "a listagem padrão não renderizou");
        const estado = await cdp.evaluate(`(function(){
          var item = document.querySelector('.am-row[data-item="MLB-PAD-1"] .am-margem');
          var fam = document.querySelector('${linhaFam("FAM-1")} .am-margem');
          var vs = fam.querySelectorAll('.am-margem__valor');
          return {
            itemValor: (item.querySelector('.am-margem__valor') || {}).textContent || null,
            itemTip: (item.querySelector('.vf-info__tip') || {}).textContent || null,
            famValores: Array.prototype.map.call(vs, function(v){ return v.textContent.trim(); }),
            famTip: (fam.querySelector('.vf-info__tip') || {}).textContent || null,
          }; })()`);
        // Mesmo fuso da máquina (Chrome headless e Node rodam no mesmo host).
        function quando(iso) {
          const d = new Date(iso); const z = (n) => String(n).padStart(2, "0");
          return z(d.getDate()) + "/" + z(d.getMonth() + 1) + " às " + z(d.getHours()) + ":" + z(d.getMinutes());
        }
        assert.ok(chamadasFamilias.some((c) => !c.ordenarPor), "pré-condição: listagem padrão, sem ordenarPor");
        assert.strictEqual(estado.itemValor, "17,2%", "item: margem do snapshot já na ordenação padrão");
        assert.deepStrictEqual(estado.famValores, ["24,4%", "35,5%"], "família: faixa (mín em cima, máx embaixo) já na ordenação padrão");
        assert.ok((estado.itemTip || "").includes("Margem projetada calculada em " + quando(calcItem) + "."),
          "tooltip do item diz QUANDO a margem projetada (snapshot) foi calculada: " + estado.itemTip);
        assert.ok((estado.famTip || "").includes("Margem projetada calculada em " + quando(calcFam) + "."),
          "tooltip da família também informa o horário do cálculo: " + estado.famTip);
        for (const tip of [estado.itemTip, estado.famTip]) {
          assert.ok(!/ontem|\bhá \d|Calculada /.test(tip),
            "tooltip não pode usar texto relativo que pareça 'o anúncio foi atualizado ontem': " + tip);
        }
      } finally {
        listagemPadraoHandler = null;
        performanceHandler = null;
      }
    });

    await check("39a6 — faturamento_desc (ordenação ≠ margem): família também renderiza a faixa de margem, com o (i) ao lado", async () => {
      ordenarPorGlobalHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        ordenacaoAplicada: true, ordenacaoIndisponivel: null,
        anuncios: [
          { tipo: "familia", key: "fam:FAM-1", family_id: "FAM-1", family_name: "Camiseta Dry Fit Masculina",
            titulo: "Camiseta Dry Fit Masculina", faturamentoPercentual: 0.6, margemProjetadaPercent: null,
            margemProjetadaComputable: false, margemProjetadaMinPercent: 8, margemProjetadaMaxPercent: 21.5,
            cover: { thumbnail: null } },
          { tipo: "item", item_id: "MLB-FAT-1", key: "item:MLB-FAT-1", titulo: "Item F", status: "active",
            faturamentoPercentual: 0.4, margemProjetadaPercent: 11, margemProjetadaComputable: true,
            margemProjetadaStatus: "HEALTHY", cover: { thumbnail: null } },
        ],
        paginacao: { page: 1, limit: 20, total: 2, totalPaginas: 1 },
      });
      performanceHandler = semMargemAoVivo;
      try {
        await recarregar();
        await ordenarPorColuna(cdp, "faturamento");
        await waitFor(cdp, `document.querySelector('.am-row[data-item="MLB-FAT-1"]')`, "a listagem por faturamento não renderizou");
        const estado = await cdp.evaluate(`(function(){
          var vs = document.querySelectorAll('${linhaFam("FAM-1")} .am-margem .am-margem__valor');
          return {
            fam: Array.prototype.map.call(vs, function(v){ return v.textContent.trim(); }),
            item: (document.querySelector('.am-row[data-item="MLB-FAT-1"] .am-margem__valor') || {}).textContent || null,
          }; })()`);
        assert.deepStrictEqual(estado.fam, ["8,0%", "21,5%"], "família com faixa também fora da ordenação por margem");
        assert.strictEqual(estado.item, "11,0%");

        // (i) AO LADO dos valores e centralizado na altura deles — nunca embaixo.
        const geo = await cdp.evaluate(`(function(){
          function medir(cel){
            var vs = cel.querySelectorAll('.am-margem__valor'), i = cel.querySelector('.am-margem__info').getBoundingClientRect();
            var topo = vs[0].getBoundingClientRect().top, base = vs[vs.length - 1].getBoundingClientRect().bottom;
            var direita = Math.max.apply(null, Array.prototype.map.call(vs, function(v){ return v.getBoundingClientRect().right; }));
            return { aoLado: i.left >= direita, desvio: Math.abs((i.top + i.bottom) / 2 - (topo + base) / 2) };
          }
          return { fam: medir(document.querySelector('${linhaFam("FAM-1")} .am-margem')),
                   item: medir(document.querySelector('.am-row[data-item="MLB-FAT-1"] .am-margem')) }; })()`);
        for (const [onde, g] of Object.entries(geo)) {
          assert.strictEqual(g.aoLado, true, `${onde}: o (i) fica à direita da margem`);
          assert.ok(g.desvio <= 3, `${onde}: o (i) fica centralizado na altura dos valores (desvio ${g.desvio}px)`);
        }
      } finally {
        ordenarPorGlobalHandler = null;
        performanceHandler = null;
      }
    });

    await check("39b — margem_asc: SNAPSHOT_INDISPONIVEL mostra aviso inline, não quebra a lista", async () => {
      ordenarPorGlobalHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        ordenacaoAplicada: false,
        ordenacaoIndisponivel: { codigo: "SNAPSHOT_INDISPONIVEL", mensagem: "Margem projetada ainda não foi calculada para este cliente." },
        anuncios: [{ tipo: "item", item_id: "MLB-SEMUP", key: "item:MLB-SEMUP", titulo: "Item A", status: "active", cover: { thumbnail: null } }],
        paginacao: { page: 1, limit: 20, total: 1, totalPaginas: 1 },
      });
      try {
        await recarregar();
        await ordenarPorColuna(cdp, "margem");
        await waitFor(cdp, `document.querySelectorAll('.am-listagem > .am-row').length === 1`, "lista tem de continuar respondendo mesmo sem ordenação");
        await waitFor(cdp, `(function(){
          var el = document.getElementById('am-ordenacao-aviso');
          return el && !el.hidden && el.textContent.includes('Margem projetada ainda não foi calculada');
        })()`, "aviso de ordenacaoIndisponivel deveria aparecer com a mensagem do backend");
      } finally {
        ordenarPorGlobalHandler = null;
      }
    });

    await check("39c — vendidos_desc (GLOBAL): o front confia na ordem do backend, sem reordenar localmente", async () => {
      chamadasFamilias.length = 0;
      ordenarPorGlobalHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        ordenacaoAplicada: true, ordenacaoIndisponivel: null,
        anuncios: [
          { tipo: "item", item_id: "MLB-SEMUP", key: "item:MLB-SEMUP", titulo: "Item A", status: "active", faturamentoUnidades: 20, curvaAbc: "A", cover: { thumbnail: null } },
          { tipo: "familia", family_id: "FAM-1", key: "fam:FAM-1", family_name: "Camiseta Dry Fit Masculina", titulo: "Camiseta Dry Fit Masculina", faturamentoUnidades: 7, curvaAbc: "B", cover: { thumbnail: null } },
          { tipo: "item", item_id: "MLB-SEMVAR", key: "item:MLB-SEMVAR", titulo: "Item B", status: "active", faturamentoUnidades: 0, curvaAbc: "C", cover: { thumbnail: null } },
        ],
        paginacao: { page: 1, limit: 20, total: 3, totalPaginas: 1 },
      });
      try {
        await recarregar();
        await ordenarPorColuna(cdp, "vendidos");
        await waitFor(cdp, `(function(){ var r = document.querySelector('.am-listagem > .am-row');
          return r && r.getAttribute('data-item') === 'MLB-SEMUP' && document.querySelectorAll('.am-listagem > .am-row').length === 3; })()`,
          "a lista (vendidos_desc) não carregou");
        const ordem = await cdp.evaluate(`Array.from(document.querySelectorAll('.am-listagem > .am-row')).map(function(r){
          return r.getAttribute('data-item') || r.getAttribute('data-familia'); })`);
        assert.deepStrictEqual(ordem, ["MLB-SEMUP", "FAM-1", "MLB-SEMVAR"],
          "o front confia na ordem que o backend mandou (20, 7, 0) — nenhum reshuffle local");
        assert.ok(chamadasFamilias.some((c) => c.ordenarPor === "vendidos_desc"), "a listagem precisa levar ordenarPor=vendidos_desc");
      } finally {
        ordenarPorGlobalHandler = null;
      }
    });

    /* ── 39d-h: ordenação GLOBAL por Faturamento — o valor que ordena chega
       pronto na própria listagem e pinta as células sem 2ª chamada ───── */
    const reaisDe = (t) => Number(String(t).replace(/[^\d,−-]/g, "").replace(",", ".").replace("−", "-"));
    const periodoDe = (sel) => cdp.evaluate(`(function(){
      var l = document.querySelector(${JSON.stringify(sel)});
      if (!l) return null;
      var c = function(k){ return l.querySelector('.am-c--' + k); };
      var abc = c('faturamento').querySelector('.am-abc');
      var lucro = c('lucro').querySelector('.am-selo');
      return {
        vendidos: c('vendidos').textContent.trim(),
        faturamento: (c('faturamento').querySelector('.am-num') || c('faturamento')).textContent.trim(),
        abc: abc ? abc.textContent.trim() : null,
        abcTitulo: abc ? abc.getAttribute('title') : null,
        lucro: c('lucro').textContent.trim(),
        lucroNegativo: Boolean(lucro && lucro.classList.contains('am-selo--negativa')),
        lucroTitulo: lucro ? lucro.getAttribute('title') : null,
      }; })()`);

    await check("39d — faturamento_desc: o front manda ordenarPor e PINTA Vendidos/Faturamento/Lucro/ABC direto da resposta, sem 2ª chamada de período", async () => {
      ordenarPorGlobalHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        ordenacaoAplicada: true, ordenacaoIndisponivel: null,
        anuncios: [
          { tipo: "item", item_id: "MLB-FAT-A", key: "item:MLB-FAT-A", titulo: "Item A", status: "active",
            faturamentoPercentual: 0.3, faturamentoValor: 3000, faturamentoUnidades: 30, faturamentoPeriodoDias: 30,
            faturamentoLucro: 450, faturamentoMargemPeriodo: 15, curvaAbc: "A", cover: { thumbnail: null } },
          { tipo: "item", item_id: "MLB-FAT-B", key: "item:MLB-FAT-B", titulo: "Item B", status: "active",
            faturamentoPercentual: 0.1, faturamentoValor: 1000, faturamentoUnidades: 10, faturamentoPeriodoDias: 30,
            faturamentoLucro: -20, faturamentoMargemPeriodo: -2, curvaAbc: "B", cover: { thumbnail: null } },
        ],
        paginacao: { page: 1, limit: 20, total: 2, totalPaginas: 1 },
      });
      try {
        await recarregar();
        chamadasFamilias.length = 0;
        chamadasPerformance.length = 0;
        await ordenarPorColuna(cdp, "faturamento");
        await waitFor(cdp, `(function(){ var r = document.querySelector('.am-listagem > .am-row');
          return r && r.getAttribute('data-item') === 'MLB-FAT-A'; })()`, "MLB-FAT-A (R$ 3.000) deveria vir primeiro");
        const a = await periodoDe('.am-row[data-item="MLB-FAT-A"]');
        const b = await periodoDe('.am-row[data-item="MLB-FAT-B"]');
        assert.strictEqual(a.vendidos, "30 un.");
        assert.strictEqual(a.faturamento, "R$ 3.000,00");
        assert.strictEqual(a.abc, "A");
        assert.ok(/^Curva ABC A: até 80% do faturamento nos últimos 30 dias/.test(a.abcTitulo || ""), a.abcTitulo);
        assert.strictEqual(a.lucro, "R$ 450,00");
        assert.strictEqual(a.lucroTitulo, "Margem de 15,0% sobre o faturamento nos últimos 30 dias.");
        assert.strictEqual(b.lucro, "−R$ 20,00", "lucro negativo com sinal de menos, nunca 'R$ -20,00'");
        assert.strictEqual(b.lucroNegativo, true, "lucro negativo usa o selo de risco");
        assert.strictEqual(b.abc, "B");
        await sleep(300);
        assert.ok(!chamadasPerformance.some((c) => c.incluirFaturamento && c.itemIds.some((id) => /^MLB-FAT-/.test(id))),
          "o período já veio na listagem — não pode ser pedido de novo a /performance");
        assert.ok(chamadasFamilias.some((c) => c.ordenarPor === "faturamento_desc"));
      } finally {
        ordenarPorGlobalHandler = null;
      }
    });

    await check("39e — trocar de página com faturamento_desc ativo: ordenarPor viaja para a página 2, o cabeçalho continua marcado, e o ranking NÃO reinicia", async () => {
      ordenarPorGlobalHandler = (qs) => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        ordenacaoAplicada: true, ordenacaoIndisponivel: null,
        anuncios: qs.get("page") === "2"
          ? [
              { tipo: "item", item_id: "MLB-PAG2-A", key: "item:MLB-PAG2-A", titulo: "Item pág2 A", status: "active", faturamentoPercentual: 0.10, faturamentoValor: 1000, curvaAbc: "B", cover: { thumbnail: null } },
              { tipo: "item", item_id: "MLB-PAG2-B", key: "item:MLB-PAG2-B", titulo: "Item pág2 B", status: "active", faturamentoPercentual: 0.05, faturamentoValor: 500, curvaAbc: "C", cover: { thumbnail: null } },
            ]
          : [
              { tipo: "item", item_id: "MLB-PAG1-A", key: "item:MLB-PAG1-A", titulo: "Item pág1 A", status: "active", faturamentoPercentual: 0.30, faturamentoValor: 3000, curvaAbc: "A", cover: { thumbnail: null } },
              { tipo: "item", item_id: "MLB-PAG1-B", key: "item:MLB-PAG1-B", titulo: "Item pág1 B", status: "active", faturamentoPercentual: 0.20, faturamentoValor: 2000, curvaAbc: "A", cover: { thumbnail: null } },
            ],
        paginacao: { page: Number(qs.get("page") || 1), limit: 2, total: 4, totalPaginas: 2 },
      });
      try {
        await recarregar();
        chamadasFamilias.length = 0;
        await ordenarPorColuna(cdp, "faturamento");
        await waitFor(cdp, `document.querySelector('.am-row[data-item="MLB-PAG1-A"]')`, "página 1 não carregou");
        const ultimaPag1 = (await periodoDe('.am-row[data-item="MLB-PAG1-B"]')).faturamento;
        await clicar(cdp, '#am-pag-next');
        await waitFor(cdp, `document.querySelector('.am-row[data-item="MLB-PAG2-A"]')`, "página 2 não carregou");
        const primeiraPag2 = (await periodoDe('.am-row[data-item="MLB-PAG2-A"]')).faturamento;

        assert.ok(chamadasFamilias.some((c) => c.page === "2" && c.ordenarPor === "faturamento_desc"),
          "a chamada da página 2 tem de levar ordenarPor=faturamento_desc");
        const cab = await cdp.evaluate(`document.querySelector('.am-listagem__head > .am-c--faturamento').getAttribute('aria-sort')`);
        assert.strictEqual(cab, "descending", "trocar de página NÃO pode desmarcar a ordenação do cabeçalho");
        assert.ok(reaisDe(ultimaPag1) > reaisDe(primeiraPag2),
          `último item da página 1 (${ultimaPag1}) tem de ser MAIOR que o primeiro da página 2 (${primeiraPag2})`);
      } finally {
        ordenarPorGlobalHandler = null;
      }
    });

    await check("39f — ordenacaoIndisponivel (faturamento): mostra aviso inline, não quebra a lista", async () => {
      ordenarPorGlobalHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        ordenacaoAplicada: false,
        ordenacaoIndisponivel: { codigo: "BASE_NAO_VINCULADA", mensagem: "Vincule uma Base para ordenar por Faturamento." },
        anuncios: [{ tipo: "item", item_id: "MLB-SEMUP", key: "item:MLB-SEMUP", titulo: "Item A", status: "active", cover: { thumbnail: null } }],
        paginacao: { page: 1, limit: 20, total: 1, totalPaginas: 1 },
      });
      try {
        await recarregar();
        await ordenarPorColuna(cdp, "faturamento");
        await waitFor(cdp, `document.querySelectorAll('.am-listagem > .am-row').length === 1`, "lista tem de continuar respondendo mesmo sem ordenação");
        await waitFor(cdp, `(function(){
          var el = document.getElementById('am-ordenacao-aviso');
          return el && !el.hidden && el.textContent.includes('Vincule uma Base');
        })()`, "aviso de ordenacaoIndisponivel deveria aparecer com a mensagem do backend");
      } finally {
        ordenarPorGlobalHandler = null;
      }
    });

    await check("39g — o front NUNCA reordena localmente para critério global: renderiza EXATAMENTE a ordem que o backend mandou", async () => {
      ordenarPorGlobalHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        ordenacaoAplicada: true, ordenacaoIndisponivel: null,
        anuncios: [
          { tipo: "item", item_id: "MLB-FORA-1", key: "item:MLB-FORA-1", titulo: "X", status: "active", faturamentoPercentual: 0.10, faturamentoValor: 100, curvaAbc: "C", cover: { thumbnail: null } },
          { tipo: "item", item_id: "MLB-FORA-2", key: "item:MLB-FORA-2", titulo: "Y", status: "active", faturamentoPercentual: 0.30, faturamentoValor: 300, curvaAbc: "A", cover: { thumbnail: null } },
          { tipo: "item", item_id: "MLB-FORA-3", key: "item:MLB-FORA-3", titulo: "Z", status: "active", faturamentoPercentual: 0.20, faturamentoValor: 200, curvaAbc: "B", cover: { thumbnail: null } },
        ],
        paginacao: { page: 1, limit: 20, total: 3, totalPaginas: 1 },
      });
      try {
        await recarregar();
        await ordenarPorColuna(cdp, "faturamento");
        await waitFor(cdp, `document.querySelector('.am-row[data-item="MLB-FORA-1"]')`, "lista não carregou");
        await sleep(300); // dá tempo de um eventual reordenamento local depois de /performance
        const ordem = await cdp.evaluate(`Array.from(document.querySelectorAll('.am-listagem > .am-row')).map(function(r){
          return r.getAttribute('data-item'); })`);
        assert.deepStrictEqual(ordem, ["MLB-FORA-1", "MLB-FORA-2", "MLB-FORA-3"],
          `o front reordenou localmente: ${JSON.stringify(ordem)}`);
      } finally {
        ordenarPorGlobalHandler = null;
      }
    });

    await check("39h — faturamento_desc com FAMÍLIA fechada misturada a item: o consolidado pinta na chave certa (family_id, não item_id)", async () => {
      ordenarPorGlobalHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        ordenacaoAplicada: true, ordenacaoIndisponivel: null,
        anuncios: [
          // Família primeiro, de propósito: se o valor consolidado fosse para o
          // cache de ITEM chaveado por family_id, a célula da família ficaria
          // "carregando"/"Sem venda".
          { tipo: "familia", key: "fam:FAM-1", family_id: "FAM-1", family_name: "Camiseta Dry Fit Masculina",
            titulo: "Camiseta Dry Fit Masculina", faturamentoPercentual: 0.42, faturamentoValor: 4200, faturamentoUnidades: 42,
            curvaAbc: "A", cover: { thumbnail: null } },
          { tipo: "item", item_id: "MLB-SEMUP", key: "item:MLB-SEMUP", titulo: "Item A", status: "active",
            faturamentoPercentual: 0.15, faturamentoValor: 1500, faturamentoUnidades: 15, curvaAbc: "B", cover: { thumbnail: null } },
        ],
        paginacao: { page: 1, limit: 20, total: 2, totalPaginas: 1 },
      });
      try {
        await recarregar();
        chamadasPerformance.length = 0;
        await ordenarPorColuna(cdp, "faturamento");
        await waitFor(cdp, `document.querySelector('${linhaFam("FAM-1")}') && document.querySelectorAll('.am-listagem > .am-row').length === 2`,
          "a lista (família + item) não renderizou");
        const painelAberto = await cdp.evaluate(`(function(){ var p = document.querySelector('${painelFam("FAM-1")}'); return Boolean(p && !p.hidden); })()`);
        assert.strictEqual(painelAberto, false, "pré-condição: o painel de FAM-1 precisa estar FECHADO");
        const fam = await periodoDe(linhaFam("FAM-1"));
        const item = await periodoDe('.am-row[data-item="MLB-SEMUP"]');
        assert.deepStrictEqual([fam.vendidos, fam.faturamento, fam.abc], ["42 un.", "R$ 4.200,00", "A"],
          `a linha FECHADA da família mostra o consolidado: ${JSON.stringify(fam)}`);
        assert.deepStrictEqual([item.vendidos, item.faturamento, item.abc], ["15 un.", "R$ 1.500,00", "B"],
          `o anúncio mostra o próprio valor: ${JSON.stringify(item)}`);
        await sleep(300);
        assert.ok(!chamadasPerformance.some((c) => c.familias.includes("FAM-1")),
          "o consolidado da família já veio na listagem — não pode ser pedido de novo por familias=");
      } finally {
        ordenarPorGlobalHandler = null;
      }
    });

    await check("39i — carregar a lista (SEM ordenar) já preenche Vendidos, Faturamento (com a Curva ABC) e Lucro — avulso na 1ª chamada, família numa chamada própria", async () => {
      chamadasPerformance.length = 0;
      performanceHandler = (ids, conta, familias) => {
        const margem = {};
        ids.forEach((id) => {
          margem[id] = MARGEM_FIXTURE[id] || { origem: "projected", margin: 0.2, marginPercent: 20, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [] };
        });
        return {
          ok: true, metricas7d: {}, margem, margemIndisponivel: null,
          faturamento: {
            periodoDias: 30,
            porItem: { "MLB-SEMUP": 0.095, "MLB-SEMVAR": 0.011 },
            porFamilia: { "FAM-1": 0.333 },
            porItemValor: { "MLB-SEMUP": 950.5, "MLB-SEMVAR": 11 },
            porFamiliaValor: { "FAM-1": 3330 },
            porItemUnidades: { "MLB-SEMUP": 12, "MLB-SEMVAR": 1 },
            porFamiliaUnidades: { "FAM-1": 1234 },
            // MLB-SEMVAR vendeu mas o lucro não fechou (faltou custo): "Sem lucro".
            porItemLucro: { "MLB-SEMUP": 120 },
            porItemMargemPeriodo: { "MLB-SEMUP": 12.6 },
            porFamiliaLucro: { "FAM-1": -50 },
            porFamiliaMargemPeriodo: { "FAM-1": -1.5 },
          },
          curvaAbc: { periodoDias: 30, porItem: { "MLB-SEMUP": "A", "MLB-SEMVAR": "C" }, porFamilia: { "FAM-1": "B" } },
          unidadesVendidas: null, margemPorFamilia: null,
        };
      };
      try {
        await recarregar();
        await waitFor(cdp, `/950,50/.test((document.querySelector('.am-row[data-item="MLB-SEMUP"] .am-c--faturamento') || {}).textContent || '')`,
          "o Faturamento do anúncio não preencheu sozinho, sem o operador ordenar");
        await waitFor(cdp, `/3\\.330,00/.test((document.querySelector('${linhaFam("FAM-1")} .am-c--faturamento') || {}).textContent || '')`,
          "o Faturamento da família não preencheu sozinho, sem o operador ordenar");
        const semup = await periodoDe('.am-row[data-item="MLB-SEMUP"]');
        const semvar = await periodoDe('.am-row[data-item="MLB-SEMVAR"]');
        const fam1 = await periodoDe(linhaFam("FAM-1"));
        const fam2 = await periodoDe(linhaFam("FAM-2"));
        assert.deepStrictEqual([semup.vendidos, semup.faturamento, semup.abc, semup.lucro], ["12 un.", "R$ 950,50", "A", "R$ 120,00"]);
        assert.strictEqual(semup.lucroTitulo, "Margem de 12,6% sobre o faturamento nos últimos 30 dias.");
        assert.deepStrictEqual([semvar.vendidos, semvar.faturamento, semvar.abc, semvar.lucro], ["1 un.", "R$ 11,00", "C", "Sem lucro"],
          "vendeu mas o lucro não fechou: 'Sem lucro', nunca R$ 0,00");
        assert.deepStrictEqual([fam1.vendidos, fam1.faturamento, fam1.abc, fam1.lucro], ["1.234 un.", "R$ 3.330,00", "B", "−R$ 50,00"],
          "a família fechada mostra o CONSOLIDADO, nunca o de um filho isolado");
        assert.strictEqual(fam1.lucroNegativo, true);
        assert.deepStrictEqual([fam2.vendidos, fam2.faturamento, fam2.lucro], ["Sem venda", "Sem venda", "Sem venda"],
          "família pedida que não vendeu no período: 'Sem venda'");

        assert.ok(chamadasPerformance.some((c) => c.incluirFaturamento && c.incluirCurvaAbc && !c.familias.length && c.itemIds.includes("MLB-SEMUP")),
          "o período do avulso vem BUNDLADO na chamada de margem do carregamento automático, Curva ABC junto");
        assert.ok(chamadasPerformance.some((c) => c.incluirFaturamento && c.incluirCurvaAbc && c.familias.length > 0 && !c.itemIds.length),
          "o consolidado da família precisa de uma chamada própria, com familias= — não itera os filhos um a um");
      } finally {
        performanceHandler = null;
      }
    });

    await check("39k — família expandida: cada filho mostra o SEU faturamento; o agrupador mantém o CONSOLIDADO do backend, nunca a soma dos filhos", async () => {
      const VALOR_FILHOS = { "MLB-A1": 500, "MLB-A2": 200, "MLB-A3": 300, "MLB-A4": 100 };
      chamadasPerformance.length = 0;
      performanceHandler = (ids) => {
        const margem = {}, porItemValor = {}, porItemUnidades = {};
        ids.forEach((id) => {
          margem[id] = MARGEM_FIXTURE[id] || { origem: "projected", margin: 0.2, marginPercent: 20, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [] };
          if (VALOR_FILHOS[id] != null) { porItemValor[id] = VALOR_FILHOS[id]; porItemUnidades[id] = VALOR_FILHOS[id] / 100; }
        });
        return {
          ok: true, metricas7d: {}, margem, margemIndisponivel: null,
          faturamento: { periodoDias: 30, porItem: {}, porItemValor, porItemUnidades,
            porFamilia: { "FAM-1": 0.4 }, porFamiliaValor: { "FAM-1": 4000 }, porFamiliaUnidades: { "FAM-1": 40 } },
          unidadesVendidas: null, curvaAbc: null, margemPorFamilia: null,
        };
      };
      try {
        await recarregar();
        await waitFor(cdp, `/4\\.000,00/.test((document.querySelector('${linhaFam("FAM-1")} .am-c--faturamento') || {}).textContent || '')`,
          "família fechada: o agrupador precisa mostrar o consolidado (porFamiliaValor)");
        const antes = chamadasPerformance.length;
        await clicar(cdp, linhaFam("FAM-1"));
        await waitFor(cdp, `document.querySelector('${painelFam("FAM-1")} .am-mlb')`, "FAM-1 não expandiu");
        await waitForNode(() => chamadasPerformance.length > antes, "expandir a família não disparou uma nova chamada de performance");
        const daExpansao = chamadasPerformance.slice(antes).find((c) => c.itemIds.indexOf("MLB-A1") !== -1);
        assert.ok(daExpansao && daExpansao.incluirFaturamento, "expandir pede o período dos filhos (incluirFaturamento=1)");
        await waitFor(cdp, `/500,00/.test((document.querySelector('.am-mlb[data-item="MLB-A1"] .am-c--faturamento') || {}).textContent || '')`,
          "MLB-A1 (filho) tem de mostrar o SEU faturamento, nunca o da família");
        const filhos = await cdp.evaluate(`['MLB-A1', 'MLB-A2', 'MLB-A3', 'MLB-A4'].map(function(id){
          return document.querySelector('.am-mlb[data-item="' + id + '"] .am-c--faturamento .am-num').textContent.trim(); })`);
        assert.deepStrictEqual(filhos, ["R$ 500,00", "R$ 200,00", "R$ 300,00", "R$ 100,00"]);
        const familia = (await periodoDe(linhaFam("FAM-1"))).faturamento;
        assert.strictEqual(familia, "R$ 4.000,00",
          "o agrupador expandido não pode virar a soma dos filhos (R$ 1.100) — continua com porFamiliaValor");
      } finally {
        performanceHandler = null;
      }
    });

    /* ── 39: resiliência — falha total nunca mente nas células ─────────── */

    await check("39 — falha total de /performance: a lista continua usável, a margem do snapshot fica, e o período NÃO vira 'Sem venda'", async () => {
      chamadasPerformance.length = 0;
      performanceHandler = () => ({ ok: false, motivo: "Falha simulada de /performance" });
      try {
        await recarregar();
        await waitForNode(() => chamadasPerformance.length >= 2, "as chamadas de performance do boot não saíram");
        await sleep(400);
        const estado = await cdp.evaluate(`(function(){
          var r = document.querySelector('.am-row[data-item="MLB-SEMUP"]');
          var f = document.querySelector('${linhaFam("FAM-1")}');
          return {
            itemVendidos: r.querySelector('.am-c--vendidos').textContent.trim(),
            familiaVendidos: f.querySelector('.am-c--vendidos').textContent.trim(),
            familiaFaturamento: f.querySelector('.am-c--faturamento').textContent.trim(),
            margemValor: (r.querySelector('.am-margem__valor') || {}).textContent || null,
            linhaFocavel: r.getAttribute('tabindex') === '0',
          }; })()`);
        assert.strictEqual(estado.margemValor, "25,0%", "margem projetada vem da listagem — uma falha total de /performance não pode apagá-la");
        assert.strictEqual(estado.linhaFocavel, true, "a falha de performance não pode quebrar a linha em si");
        assert.strictEqual(estado.itemVendidos, "–", "falha no período do anúncio: travessão, nunca um número inventado");
        // Por último: a família trata a falha como "não vendeu".
        assert.notStrictEqual(estado.familiaVendidos, "Sem venda",
          "falha de /performance (familias=) virou 'Sem venda' na família — carregarFaturamentoDasFamiliasVisiveis grava null no cache mesmo com ok:false");
        assert.notStrictEqual(estado.familiaFaturamento, "Sem venda");
      } finally {
        performanceHandler = null;
      }
    });

    /* ── 39l–39t: ordenar pelo cabeçalho (molde do Lucratto) ─────────────── */

    const cabecalhoOrdem = () => cdp.evaluate(`Array.from(document.querySelectorAll('.am-listagem__head > .am-c')).map(function(c){
      var m = /am-c--([a-z]+)/.exec(c.className); var b = c.querySelector('[data-ordenar]');
      return { col: m && m[1], sort: c.getAttribute('aria-sort'), ordenar: b ? b.getAttribute('data-ordenar') : null, texto: c.textContent.trim() }; })`);

    await check("39l — estado inicial: as colunas numéricas ordenam pelo cabeçalho e nenhuma vem marcada", async () => {
      await recarregar();
      const cab = await cabecalhoOrdem();
      assert.deepStrictEqual(cab.filter((c) => c.ordenar).map((c) => c.ordenar),
        ["preco", "vendidos", "faturamento", "lucro", "margem", "criado"], "colunas ordenáveis");
      assert.ok(cab.every((c) => c.sort === "none"), `nenhuma coluna pode vir marcada: ${JSON.stringify(cab)}`);
      assert.ok(cab.every((c) => !/[↑↓]/.test(c.texto)), "sem seta antes de ordenar");
      assert.deepStrictEqual(cab.filter((c) => !c.ordenar).map((c) => c.col),
        ["sel", "anuncio", "id", "status", "tipo", "canal", "estoque", "score", "acoes"], "o resto não ordena");
    });

    await check("39m — o primeiro clique em 'Margem atual' ordena do MAIOR para o menor (margem_desc) e marca o cabeçalho", async () => {
      const antes = chamadasFamilias.length;
      await ordenarPorColuna(cdp, "margem");
      await waitForNode(() => chamadasFamilias.slice(antes).some((c) => c.ordenarPor === "margem_desc"),
        "o clique no cabeçalho não pediu ordenarPor=margem_desc");
      await waitFor(cdp, `document.querySelector('.am-listagem__head > .am-c--margem[aria-sort="descending"]')`, "o cabeçalho não ficou marcado");
      const c = (await cabecalhoOrdem()).find((x) => x.col === "margem");
      assert.strictEqual(c.texto, "Margem atual↓");
    });

    await check("39n — clicar de novo na MESMA coluna inverte (margem_asc)", async () => {
      const antes = chamadasFamilias.length;
      await ordenarPorColuna(cdp, "margem");
      await waitForNode(() => chamadasFamilias.slice(antes).some((c) => c.ordenarPor === "margem_asc"),
        "o segundo clique não inverteu para margem_asc");
      await waitFor(cdp, `document.querySelector('.am-listagem__head > .am-c--margem[aria-sort="ascending"]')`, "o cabeçalho não inverteu");
      const c = (await cabecalhoOrdem()).find((x) => x.col === "margem");
      assert.strictEqual(c.texto, "Margem atual↑");
    });

    await check("39o — trocar de coluna começa na direção padrão dela (maior primeiro), sem herdar a anterior, e desmarca a outra", async () => {
      const antes = chamadasFamilias.length;
      await ordenarPorColuna(cdp, "preco");
      await waitForNode(() => chamadasFamilias.slice(antes).some((c) => c.ordenarPor === "preco_desc"),
        "Preço não começou em preco_desc");
      await waitFor(cdp, `document.querySelector('.am-listagem__head > .am-c--preco[aria-sort="descending"]')`, "Preço não ficou marcado");
      const cab = await cabecalhoOrdem();
      assert.strictEqual(cab.find((x) => x.col === "margem").sort, "none", "a coluna anterior tem de ser desmarcada");
      assert.strictEqual(cab.filter((x) => x.sort !== "none").length, 1, "só uma coluna marcada por vez");
    });

    await check("39t — trocar de página com vendidos_desc ativo: ordenarPor viaja para a página 2 e o cabeçalho continua marcado", async () => {
      chamadasFamilias.length = 0;
      ordenarPorGlobalHandler = (qs) => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        ordenacaoAplicada: true, ordenacaoIndisponivel: null,
        anuncios: qs.get("page") === "2"
          ? [
              { tipo: "item", item_id: "MLB-UN-PAG2-A", key: "item:MLB-UN-PAG2-A", titulo: "Item pág2 A", status: "active", faturamentoUnidades: 5, curvaAbc: "B", cover: { thumbnail: null } },
              { tipo: "item", item_id: "MLB-UN-PAG2-B", key: "item:MLB-UN-PAG2-B", titulo: "Item pág2 B", status: "active", faturamentoUnidades: 2, curvaAbc: "C", cover: { thumbnail: null } },
            ]
          : [
              { tipo: "item", item_id: "MLB-UN-PAG1-A", key: "item:MLB-UN-PAG1-A", titulo: "Item pág1 A", status: "active", faturamentoUnidades: 40, curvaAbc: "A", cover: { thumbnail: null } },
              { tipo: "item", item_id: "MLB-UN-PAG1-B", key: "item:MLB-UN-PAG1-B", titulo: "Item pág1 B", status: "active", faturamentoUnidades: 20, curvaAbc: "A", cover: { thumbnail: null } },
            ],
        paginacao: { page: Number(qs.get("page") || 1), limit: 2, total: 4, totalPaginas: 2 },
      });
      try {
        await ordenarPorColuna(cdp, "vendidos");
        await waitFor(cdp, `document.querySelector('.am-row[data-item="MLB-UN-PAG1-A"]')`, "página 1 (vendidos_desc) não carregou");
        await clicar(cdp, '#am-pag-next');
        await waitFor(cdp, `document.querySelector('.am-row[data-item="MLB-UN-PAG2-A"]')`, "página 2 (vendidos_desc) não carregou");
        assert.ok(chamadasFamilias.some((c) => c.page === "2" && c.ordenarPor === "vendidos_desc"),
          "a chamada da página 2 tem de levar ordenarPor=vendidos_desc");
        const cab = await cdp.evaluate(`document.querySelector('.am-listagem__head > .am-c--vendidos').getAttribute('aria-sort')`);
        assert.strictEqual(cab, "descending", "trocar de página não pode desmarcar o cabeçalho");
        const ordemPag2 = await cdp.evaluate(`Array.from(document.querySelectorAll('.am-listagem > .am-row')).map(function(r){
          return r.getAttribute('data-item'); })`);
        assert.deepStrictEqual(ordemPag2, ["MLB-UN-PAG2-A", "MLB-UN-PAG2-B"],
          "página 2 renderiza EXATAMENTE a ordem que o backend mandou");
      } finally {
        ordenarPorGlobalHandler = null;
      }
    });

    /* ── 41: preço promocional ao vivo já na PRIMEIRA renderização ──────── */

    // Bug reportado: com a página cheia (24 anúncios avulsos — o `limit` da
    // listagem), alguns anúncios com promoção ativa mostravam na lista só o
    // par do SNAPSHOT (original_price/price da última sincronização) e só
    // passavam a mostrar o preço promocional real depois de abrir o modal e
    // expandir "Composição da margem". Causa: o Motor de Margem processa no
    // máximo 20 itens por chamada (PAGE_LIMIT_MAX, teto do multiget
    // /items?ids= do ML — motorMargemService.enrichBatch corta em silêncio),
    // e o front mandava os 24 numa chamada só. Os 4 últimos voltavam sem
    // `margem[itemId]` e ficavam marcados como resolvidos, sem preço ao vivo;
    // a composição, que pede de novo 1 item só, era quem "consertava".
    // O handler abaixo imita o backend real: só os 20 primeiros ids de CADA
    // chamada ganham `margem` (e com ela precoAtual/precoOriginal).
    const MOTOR_TETO = 20;
    const idsPreco = Array.from({ length: 24 }, (_, i) => "MLB-PRC-" + String(i + 1).padStart(2, "0"));
    // Sem promoção ao vivo: índices 3, 7, 11... (a cada 4) — incluindo o
    // PRC-24, que era cortado. PRC-23 tem snapshot SEM promoção mas o Motor
    // traz promoção ao vivo (deve nascer riscado). PRC-20 tinha promoção no
    // snapshot que já acabou (deve voltar a preço único — fallback).
    function precoAoVivo(id) {
      const n = Number(id.slice(-2));
      if (n === 20) return { precoAtual: 99.9, precoOriginal: null };
      if (n % 4 === 0) return { precoAtual: 94.9, precoOriginal: 94.9 };
      return { precoAtual: 84.9, precoOriginal: 99.9 };
    }
    function linhaPreco(id) {
      const n = Number(id.slice(-2));
      return {
        tipo: "item", key: "item:" + id, item_id: id, family_id: null, titulo: "Produto " + id,
        sku: "SKU-" + id, status: "active", moeda: "BRL", estoque: 10, vendidos: 1,
        preco: 94.9, preco_original: n === 23 ? null : 99.9,
        permalink: null, thumbnail: null, pictures_count: 1, is_full: false, catalog_listing: false,
        listing_type_id: "gold_special", score_venforce: 60, revisado: false,
        cover: { thumbnail: null, user_product_id: null },
        margemProjetadaPercent: 20, margemProjetadaComputable: true, margemProjetadaStatus: "HEALTHY",
        margemProjetadaCalculadaEm: "2026-09-20T10:00:00Z",
      };
    }
    function performancePrecoComTeto(ids) {
      const margem = {};
      ids.slice(0, MOTOR_TETO).forEach((id) => {
        margem[id] = Object.assign(
          { origem: "projected", margin: 0.2, marginPercent: 20, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [] },
          idsPreco.indexOf(id) !== -1 ? precoAoVivo(id) : {}
        );
      });
      return { ok: true, metricas7d: {}, margem, margemIndisponivel: null, composicao: {},
        faturamento: null, unidadesVendidas: null, curvaAbc: null, margemPorFamilia: null };
    }
    function lerCelulasPreco() {
      return cdp.evaluate(`(function(){
        var r = {};
        document.querySelectorAll('.am-row[data-item^="MLB-PRC-"]').forEach(function(row){
          var cel = row.querySelector('.am-c--preco .am-preco');
          var n = cel.querySelector('.am-num'), p = cel.querySelector('.am-promo');
          r[row.getAttribute('data-item')] = {
            dica: p ? p.getAttribute('data-dica') : null,
            atual: n ? n.textContent.trim() : cel.textContent.trim(),
            html: cel.outerHTML,
          };
        });
        return r; })()`);
    }
    function esperadoPreco(id) {
      const v = precoAoVivo(id);
      const promo = v.precoOriginal != null && v.precoOriginal > v.precoAtual;
      const fmt = (n) => "R$ " + n.toFixed(2).replace(".", ",");
      return {
        dica: promo ? "De " + fmt(v.precoOriginal) + " · " + Math.round((1 - v.precoAtual / v.precoOriginal) * 100) + "% de desconto" : null,
        atual: fmt(v.precoAtual),
      };
    }

    await check("41a — página cheia (24 avulsos): TODOS os anúncios já mostram o preço ao vivo na primeira renderização, sem abrir modal nem composição", async () => {
      listagemPadraoHandler = () => ({
        ok: true, cliente: { slug: "n97", nome: "N97 Comercial" },
        anuncios: idsPreco.map(linhaPreco),
        paginacao: { page: 1, limit: 24, total: 24, totalPaginas: 1 },
      });
      performanceHandler = performancePrecoComTeto;
      pedidos.length = 0;
      chamadasPerformance.length = 0;
      await recarregar();
      await waitFor(cdp, `document.querySelectorAll('.am-row[data-item^="MLB-PRC-"]').length === 24`, "a página de 24 anúncios não renderizou");
      await waitFor(cdp, `(function(){
        var c = document.querySelector('.am-row[data-item="MLB-PRC-24"] .am-c--preco');
        var d = document.querySelector('.am-row[data-item="MLB-PRC-01"] .am-c--preco .am-num');
        var e = document.querySelector('.am-row[data-item="MLB-PRC-21"] .am-c--preco .am-num');
        return c && /94,90/.test(c.textContent) && !c.querySelector('.am-promo') &&
          d && /84,90/.test(d.textContent) && e && /84,90/.test(e.textContent);
      })()`, "o preço ao vivo não chegou a todos os anúncios da página (os que passam do teto do Motor ficaram no snapshot)");

      const celulas = await lerCelulasPreco();
      idsPreco.forEach((id) => {
        const esp = esperadoPreco(id);
        assert.strictEqual(celulas[id].dica, esp.dica, `${id}: promoção errada (${celulas[id].dica})`);
        assert.strictEqual(celulas[id].atual, esp.atual, `${id}: preço vigente errado (${celulas[id].atual})`);
      });
      const comMargem = chamadasPerformance.filter((c) => c.incluirMargem && c.itemIds.some((id) => id.startsWith("MLB-PRC-")));
      assert.ok(comMargem.length >= 2, "24 anúncios precisam ser divididos em mais de um lote");
      comMargem.forEach((c) => assert.ok(c.itemIds.length <= MOTOR_TETO,
        `nenhum lote com margem pode passar do teto do Motor (${MOTOR_TETO}): veio ${c.itemIds.length}`));
      const pedidosUnicos = new Set();
      comMargem.forEach((c) => c.itemIds.forEach((id) => {
        assert.ok(!pedidosUnicos.has(id), `${id} foi pedido em dois lotes`);
        pedidosUnicos.add(id);
      }));
      assert.strictEqual(pedidosUnicos.size, 24, "todos os 24 anúncios precisam ser pedidos, uma vez só");
    });

    await check("41b — abrir o modal NÃO muda o visual da listagem (o preço já estava certo) e não é pré-requisito do preço", async () => {
      const antes = await lerCelulasPreco();
      await clicar(cdp, '.am-row[data-item="MLB-PRC-22"]');
      await waitFor(cdp, "document.getElementById('am-det-titulo')", "o modal não abriu");
      await sleep(300);
      const comModal = await lerCelulasPreco();
      idsPreco.forEach((id) => assert.strictEqual(comModal[id].html, antes[id].html, `${id}: abrir o modal mudou a célula de preço da lista`));
      await clicar(cdp, '.am-det-modal [data-acao="fechar"]');
      await waitFor(cdp, "!document.querySelector('.am-det-modal')", "o modal não fechou");
      const depois = await lerCelulasPreco();
      idsPreco.forEach((id) => assert.strictEqual(depois[id].html, antes[id].html, `${id}: fechar o modal mudou a célula de preço da lista`));
    });

    await check("41c — recarregar a MESMA página de 24 usa o cache: nenhum lote novo de margem, preço continua ao vivo", async () => {
      const antes = await lerCelulasPreco();
      chamadasPerformance.length = 0;
      await cdp.evaluate(`document.querySelector('#am-catalogo-container').innerHTML = ''`);
      // Uma busca refaz a listagem (o handler devolve as mesmas 24 linhas).
      await cdp.evaluate(`(function(){
        var i = document.getElementById('am-busca');
        i.value = 'MLB-PRC';
        i.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitFor(cdp, `document.querySelectorAll('.am-row[data-item^="MLB-PRC-"]').length === 24`, "a página não recarregou");
      await sleep(400);
      const pediuMargemDeNovo = chamadasPerformance.filter((c) => c.incluirMargem && c.itemIds.some((id) => id.startsWith("MLB-PRC-")));
      assert.deepStrictEqual(pediuMargemDeNovo, [], "itens já resolvidos (inclusive os do 2º lote) não podem ser pedidos de novo");
      const depois = await lerCelulasPreco();
      idsPreco.forEach((id) => {
        assert.strictEqual(depois[id].dica, antes[id].dica, `${id}: promoção mudou ao recarregar`);
        assert.strictEqual(depois[id].atual, antes[id].atual, `${id}: preço vigente mudou ao recarregar (render inicial já deve ler o cache)`);
      });
      listagemPadraoHandler = null;
      performanceHandler = null;
    });

    /* ── 40: nenhum erro de JS na página (sempre a última) ──────────────── */

    await check("40 — nenhum erro de JavaScript durante os fluxos", async () => {
      const jsErros = errosAcumulados.concat(await cdp.evaluate("window.__erros || []"));
      assert.deepStrictEqual(jsErros, [], `erros de JS: ${JSON.stringify(jsErros)}`);
      assert.deepStrictEqual(excecoes, [], `exceções: ${JSON.stringify(excecoes)}`);
    });

    console.log(`\n✓ ${checks} verificações da listagem unificada de Anúncios ML`);
  } catch (err) {
    try {
      const jsErros = await cdp.evaluate("window.__erros || []");
      if (jsErros && jsErros.length) console.error("erros de JS na página:", JSON.stringify(jsErros, null, 2));
    } catch (_) { /* a sessão pode já ter caído */ }
    throw err;
  } finally {
    if (cdp) cdp.close();
    chrome.kill("SIGTERM");
    server.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
