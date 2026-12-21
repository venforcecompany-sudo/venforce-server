// Funções do Portal × autorização que as sustenta. Só entra com `app` a relação
// lida no código (`evidencia`); sem prova a função fica "nao_verificada".
// `desligada(cfg, conta)`: existe, mas uma flag do servidor a mantém fora do ar.
const CAPACIDADES = Object.freeze({
  shopee: [
    { id: "fechamento", curto: "fechamento", rotulo: "Fechamento financeiro", app: "erp", nota: "Pela API; o envio de planilha não depende desta conexão.",
      desligada: (cfg, conta) => !cfg.fechamentoLiberado(conta.id), evidencia: "services/shopee/fechamento/fechamentoShopeeApiService.js" },
    { id: "pedidos", curto: "pedidos", rotulo: "Consulta de pedidos", app: "erp", nota: "Pedidos e repasses são lidos dentro do fechamento.",
      desligada: (cfg, conta) => !cfg.fechamentoLiberado(conta.id), evidencia: "services/shopee/fechamento/shopeeShopApi.js" },
    { id: "ads", curto: "Ads", rotulo: "Coleta de Ads", app: "marketing", evidencia: "services/shopee/ads/shopeeAdsService.js" },
    { id: "relampago", curto: "relâmpago", rotulo: "Ofertas relâmpago", app: "marketing", evidencia: "services/shopee/shopeeFlashSaleService.js" },
    { id: "automacoes", curto: "automações", rotulo: "Automações", app: "marketing", nota: "Hoje: recorrência de ofertas relâmpago.",
      desligada: (cfg) => !cfg.recorrenciaRelampago, evidencia: "services/shopee/shopeeFlashSaleRecorrenciaService.js" },
    { id: "produtos", curto: "produtos", rotulo: "Produtos", app: null, nota: "O app Product é autorizado, mas nenhum módulo do Portal o utiliza ainda." },
    { id: "anuncios", curto: "anúncios", rotulo: "Gestão de anúncios", app: null, nota: "Não há módulo de anúncios Shopee no Portal." },
    { id: "promocoes", curto: "promoções", rotulo: "Promoções", app: null, nota: "Além das ofertas relâmpago, não há módulo de promoções Shopee no Portal." },
    { id: "central_vendas", curto: "Central de Vendas", rotulo: "Central de Vendas", app: null, nota: "A sincronização pela API atende só o Mercado Livre." },
  ],
  meli: [
    { id: "central_vendas", curto: "Central de Vendas", rotulo: "Central de Vendas", app: "conta", evidencia: "services/centralVendas/centralVendasSyncService.js" },
    { id: "pedidos", curto: "pedidos", rotulo: "Consulta de pedidos", app: "conta", evidencia: "services/centralVendas/centralVendasSyncService.js" },
    { id: "anuncios", curto: "anúncios", rotulo: "Gestão de anúncios", app: "conta", evidencia: "services/meliAnuncios/meliSyncService.js" },
    { id: "produtos", curto: "produtos", rotulo: "Produtos", app: "conta", nota: "Lidos junto com os anúncios.", evidencia: "services/meliAnuncios/meliSyncService.js" },
    { id: "promocoes", curto: "promoções", rotulo: "Promoções", app: "conta", evidencia: "services/meliAnuncios/meliPromocoesService.js" },
    { id: "automacoes", curto: "automações", rotulo: "Automações", app: "conta", nota: "Diagnóstico e precificação de anúncios.", evidencia: "services/automacoes/diagnosticoService.js" },
    { id: "ads", curto: "Ads", rotulo: "Coleta de Ads", app: null, nota: "Depende da permissão de publicidade, que o Mercado Livre só revela ao consultar.", evidencia: "services/ads/mlAdsService.js" },
    { id: "fechamento", curto: "fechamento", rotulo: "Fechamento financeiro", app: null, nota: "Também aceita planilha; falta confirmar o que depende desta conexão." },
  ],
});

const capacidadesDoApp = (marketplace, app) => (CAPACIDADES[marketplace] || []).filter((c) => c.app === app);

function juntar(lista) {
  return lista.length < 2 ? lista.join("") : `${lista.slice(0, -1).join(", ")} e ${lista[lista.length - 1]}`;
}

function textoCapacidades(lista) {
  return juntar(lista.map((c) => (/^Central/.test(c.rotulo) ? c.rotulo : c.rotulo[0].toLowerCase() + c.rotulo.slice(1))));
}

module.exports = { CAPACIDADES, capacidadesDoApp, juntar, textoCapacidades };
