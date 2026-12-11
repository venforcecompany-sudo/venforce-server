// frontend-react/src/hooks/useFechamentoNativo.js
//
// A máquina de estados de GERAR + SALVAR um fechamento dentro do Financeiro
// V3. O que o legado (Portal/financeiro.js) fazia em ~600 linhas de DOM,
// aqui em estado React: origem das vendas (API do ML × planilha), origem dos
// custos (base vinculada × upload), envio, competência declarada pelo
// backend, divergência de período, salvamento da entrega e o 409 de
// duplicidade.
//
// REGRAS QUE ESTE HOOK EXISTE PARA GARANTIR:
//  · Cliente/Conta/Período/Marketplace NÃO são escolhidos aqui — vêm do VF
//    Context (o marketplace é o da OPERAÇÃO, 1 conta = 1 marketplace). O que
//    for para o backend é exatamente o que a tela mostra no cabeçalho.
//  · Origem das vendas (só MELI): "api" é o padrão — o fechamento sai dos
//    pedidos que a Central já sincronizou da API do ML. "planilha" é o fluxo
//    de sempre. Os dois geram o MESMO entregável (mesmo summary, mesma entrega).
//  · No modo API não há upload de vendas; o obrigatório é o sync do mês
//    existir. Os custos (custosOrigem) saem, por padrão, do que o sync gravou
//    ("sync"); se a base vinculada mudou depois do sync, o padrão vira
//    recalcular com a base ATUAL ("base"); e a pessoa pode enviar uma planilha
//    de custos ("upload") — em destaque quando a conta não tem base. Essa
//    planilha pode virar a base da conta (POST /importar-base, o mesmo comando
//    da tela Bases) só quando a conta AINDA NÃO tem base: atualizar uma base
//    existente é na tela Bases, com pré-visualização.
//  · No modo planilha a origem dos custos segue a base vinculada: se a
//    operação já tem base, o upload de custos NÃO é pedido; sem base, o upload
//    passa a ser obrigatório. "Usar outra planilha de custos" é um override
//    explícito, nunca o caminho principal.
//  · Competência divergente NUNCA é salva em silêncio. Sync incompleto também
//    não: exige confirmação explícita (cobertura parcial do mês).
//  · 409 ENTREGA_JA_EXISTE vira a escolha "cancelar × substituir", e
//    substituir preserva o token público.
//  · Uma ação por vez; abort em troca de contexto / unmount.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { processarFechamento, salvarEntregaFechamento, FechamentoApiError } from "../services/financeiroFechamentoApi.js";
import { processarFechamentoApi } from "../services/fechamentoViaApiApi.js";
import { processarFechamentoShopeeApi, salvarFechamentoShopeeApi } from "../services/fechamentoShopeeApi.js";
import { useStatusFechamentoShopeeApi } from "./useStatusFechamentoShopeeApi.js";
import { importarBaseDeCustos } from "../services/basesCustoApi.js";
import { montarPayloadFechamento } from "../utils/fechamentoPayload.js";
import { buscarEntrega } from "../services/entregasApi.js";
import { useBaseVinculada } from "./useBaseVinculada.js";
import { useAdsMercadoAds, origemDoAds } from "./useAdsMercadoAds.js";
import { useFullMercadoLivre, origemDoFull } from "./useFullMercadoLivre.js";
import { useStatusFechamentoApi } from "./useStatusFechamentoApi.js";
import { useSyncCentral } from "./useSyncCentral.js";

const AJUSTES_INICIAIS = { ads: "", venforce: "", affiliates: "", fullCost: "", additionalCosts: "" };
const ARQUIVOS_INICIAIS = { sales: null, costs: null, ordersAll: null };
const SALVAMENTO_INICIAL = { estado: "inativo", mensagem: null, base: null };

// Nome sugerido para a base criada a partir da planilha do modo API. Editável.
export function nomePadraoDaBase(clienteNome, clienteSlug) {
  return `Custos - ${clienteNome || clienteSlug || "cliente"} - MeLi`;
}

// Erros do modo API que pedem uma ação da pessoa, não suporte.
const MENSAGEM_POR_CODIGO = {
  CENTRAL_SEM_SYNC: "Este mês ainda não foi sincronizado com a API do Mercado Livre. Use “Sincronizar agora” e processe de novo.",
  CUSTOS_ARQUIVO_OBRIGATORIO: "Escolha a planilha de custos para processar com ela.",
  BASE_NAO_VINCULADA: "Esta conta não tem base de custos vinculada. Envie uma planilha de custos.",
  CUSTOS_PLANILHA_INVALIDA: "Nenhuma linha de custo foi reconhecida na planilha. Confira se ela tem a coluna do anúncio (MLB) e a de custo.",
  CUSTOS_ARQUIVO_GRANDE: "A planilha de custos passa do limite de 20 MB. Envie uma versão menor (só anúncio, custo e imposto).",
  UPLOAD_INVALIDO: "O envio da planilha de custos chegou incompleto. Escolha o arquivo de novo e processe.",
  CUSTOS_ORIGEM_INVALIDA: "O servidor não aceitou a origem dos custos. Escolha de novo a planilha ou a base e processe.",
  // Fechamento Shopee via API — o que aconteceu, o que ficou preservado, o que fazer.
  EXTRACAO_EM_ANDAMENTO: "Já existe uma extração da Shopee em andamento para esta conta. Aguarde terminar: ela fica gravada e depois é usada sem consultar a Shopee de novo.",
  SHOPEE_API_LIMITE: "A Shopee limitou as consultas desta loja (limite de requisições). Nada desta tentativa foi gravado. Tente de novo em alguns minutos — ou use a extração gravada, se houver, em Preparar.",
  SHOPEE_API_TIMEOUT: "A Shopee não respondeu a tempo. Nada desta tentativa foi gravado. Tente de novo; se persistir, use a extração gravada em Preparar.",
  SHOPEE_API_5XX: "A Shopee está instável agora (erro do lado dela). Nada desta tentativa foi gravado. Tente de novo em alguns minutos.",
  SHOPEE_API_GATEWAY: "O gateway de acesso à Shopee não respondeu. Nada desta tentativa foi gravado. Tente de novo; se persistir, avise o time técnico.",
  SHOPEE_API_PATH_FORA_DA_ALLOWLIST: "O gateway da Shopee ainda não libera uma consulta que o fechamento precisa. Avise o time técnico (nenhum dado foi alterado).",
  SHOPEE_API_TOKEN_INVALIDO: "A autorização da loja no app ERP da Shopee expirou ou foi revogada. Reautorize a loja em Clientes e Contas e processe de novo.",
  SHOPEE_API_SEM_PERMISSAO: "O app ERP da Shopee não tem permissão para esta consulta nesta loja. Confira a autorização da loja (somente o app ERP é usado no fechamento).",
  SHOPEE_API_NAO_CONFIGURADO: "O app ERP da Shopee não está configurado no servidor. Avise o time técnico.",
  SEM_EXTRACAO_SALVA: "Não há extração gravada deste mês. Em Preparar, escolha “Nova extração da Shopee”.",
  RESULTADO_DIVERGENTE: "A base de custos (ou a extração) mudou desde este processamento. Recalcule e salve de novo — o que vai salvo é sempre o resultado conferido no servidor.",
  FECHAMENTO_API_FORA_DO_PILOTO: "Esta conta ainda não está no piloto do fechamento Shopee via API.",
  PUBLICACAO_SHOPEE_API_NAO_HOMOLOGADA: "O link para o cliente de fechamentos pela API Shopee ainda está em homologação. O fechamento segue salvo como rascunho.",
};

// Erros do processamento que são sobre os CUSTOS: aparecem no card Custos
// (e o drawer de preparo reabre), não só no aviso geral.
export const CODIGOS_ERRO_CUSTOS = new Set([
  "CUSTOS_ARQUIVO_OBRIGATORIO",
  "CUSTOS_ARQUIVO_GRANDE",
  "UPLOAD_INVALIDO",
  "CUSTOS_ORIGEM_INVALIDA",
  "CUSTOS_PLANILHA_INVALIDA",
  "BASE_NAO_VINCULADA",
]);

// Mesmo limite do backend (multer, 20 MB): barra antes de enviar.
const LIMITE_PLANILHA_CUSTOS = 20 * 1024 * 1024;

// TikTok Shop depende de uma Base TikTok escolhida à mão (o endpoint exige
// `costsBaseId` e não aceita upload de custos) — um seletor de base que o V3
// ainda não tem. Até ele existir, TikTok continua no legado.
export const MARKETPLACES_NATIVOS = ["meli", "shopee"];

function normalizarErro(err) {
  if (err instanceof FechamentoApiError) {
    // Não são falhas técnicas: sincronizar o mês, escolher/corrigir a planilha.
    if (MENSAGEM_POR_CODIGO[err.codigo]) {
      return { mensagem: MENSAGEM_POR_CODIGO[err.codigo], codigo: err.codigo, status: err.status };
    }
    return { mensagem: err.message, codigo: err.codigo, status: err.status };
  }
  return { mensagem: err?.message || "Erro inesperado.", codigo: "desconhecido", status: 0 };
}

export function useFechamentoNativo({ clienteSlug, clienteNome, clienteId = null, clienteContaId, marketplace, periodo, onSalvo }) {
  const [estado, setEstado] = useState("form"); // form | processando | preview | salvando | salvo
  const estadoRef = useRef("form");
  estadoRef.current = estado;
  const [arquivos, setArquivos] = useState(ARQUIVOS_INICIAIS);
  const [ajustes, setAjustes] = useState(AJUSTES_INICIAIS);
  const [usarUploadDeCustos, setUsarUploadDeCustos] = useState(false);
  const [processamento, setProcessamento] = useState(null);
  const [erro, setErro] = useState(null);
  const [duplicidade, setDuplicidade] = useState(null); // { entregaId, publicado }
  const [confirmouDivergencia, setConfirmouDivergencia] = useState(false);
  const [confirmouSyncIncompleto, setConfirmouSyncIncompleto] = useState(false);
  const [entregaSalva, setEntregaSalva] = useState(null);
  // "api" é o padrão; só vale para MELI (ver fonteVendas abaixo).
  const [fonte, setFonte] = useState("api");
  // Shopee: "planilha" continua o padrão; "api" = extração direta (piloto).
  const [fonteShopee, setFonteShopee] = useState("planilha");
  const [fonteTrocaPendente, setFonteTrocaPendente] = useState(null);
  // Resultado + Excel da API Shopee por contexto+origem+ajustes: reaproveitados
  // na sessão (voltar ao formulário ou baixar de novo não recalcula).
  const cacheShopeeRef = useRef(new Map());
  // API Shopee: de onde saem os pedidos. null = automático (a extração GRAVADA
  // se existir — não consulta a Shopee —, senão uma nova extração).
  const [origemShopeeEscolhida, setOrigemShopeeEscolhida] = useState(null);
  // Modo API · custos. `manterCustosDoSync`: com a base alterada depois do
  // sync, a pessoa prefere mesmo assim os custos gravados no sync.
  const [manterCustosDoSync, setManterCustosDoSync] = useState(false);
  const [salvarComoBase, setSalvarComoBase] = useState(false);
  const [nomeBaseNova, setNomeBaseNova] = useState(null); // null = nome padrão
  const [salvamentoBase, setSalvamentoBase] = useState(SALVAMENTO_INICIAL);
  // Base criada nesta sessão (vai para metadados.baseSalva do entregável).
  const [baseSalva, setBaseSalva] = useState(null);

  const mkt = String(marketplace || "").trim().toLowerCase();
  const marketplaceSuportado = MARKETPLACES_NATIVOS.includes(mkt);
  const fonteVendas =
    (mkt === "meli" && fonte === "api") || (mkt === "shopee" && fonteShopee === "api") ? "api" : "planilha";
  // `modoApi` segue sendo o modo API do MERCADO LIVRE (sync da Central).
  const modoApi = mkt === "meli" && fonteVendas === "api";
  const modoShopeeApi = mkt === "shopee" && fonteVendas === "api";

  const base = useBaseVinculada({
    clienteSlug,
    marketplace: mkt,
    clienteContaId,
    // Fica ativa também no resultado: as pendências de custo precisam saber
    // qual é a base vinculada desta conta para oferecer a correção rápida.
    // Os deps do hook não mudam com o `estado`, então não há nova leitura.
    habilitado: marketplaceSuportado,
  });

  // Modo API: o status do sync da competência (sincronizado? completo?) e o
  // "Sincronizar agora" (admin). Só leem/disparam quando o modo API está ativo.
  const statusApi = useStatusFechamentoApi({ clienteSlug, clienteContaId, periodo, habilitado: modoApi });
  // Modo API Shopee: status da conta (app ERP, grant, base). Só lê.
  const statusShopee = useStatusFechamentoShopeeApi({ clienteSlug, clienteContaId, periodo, habilitado: modoShopeeApi });
  // A extração recém-gravada vale já, antes do status recarregar: "Recalcular"
  // logo depois de uma nova extração não pode extrair de novo.
  const extracaoRecente = modoShopeeApi && processamento?.extracao?.id ? processamento.extracao : null;
  const extracaoDoStatus = statusShopee.dados?.ultimaExtracao ?? null;
  const ultimaExtracaoShopee =
    extracaoRecente && (!extracaoDoStatus || Number(extracaoRecente.id) > Number(extracaoDoStatus.id)) ? extracaoRecente : extracaoDoStatus;
  const origemShopee =
    origemShopeeEscolhida === "shopee" || !ultimaExtracaoShopee ? "shopee" : "salva";
  useEffect(() => {
    setOrigemShopeeEscolhida(null);
  }, [clienteSlug, clienteContaId, periodo]);
  const sincronizacao = useSyncCentral({
    clienteSlug,
    clienteContaId,
    periodo,
    runEmAndamento: statusApi.runEmAndamento,
    onConcluido: statusApi.recarregar,
    habilitado: modoApi,
  });

  // Campo ADS (modelo B): o investimento do Mercado Ads entra sozinho no
  // campo. Só substitui o campo quando ele está vazio ou ainda tem o valor
  // que a API pôs antes (troca de conta/período, ↻) — nunca por cima do que
  // a pessoa digitou.
  const ads = useAdsMercadoAds({
    clienteSlug,
    clienteContaId,
    periodo,
    habilitado: mkt === "meli",
  });
  const ultimoAdsDaApiRef = useRef(null);
  useEffect(() => {
    if (ads.status !== "ok" || ads.valorCampo === null) return;
    const anterior = ultimoAdsDaApiRef.current;
    const novo = ads.valorCampo;
    ultimoAdsDaApiRef.current = novo;
    setAjustes((a) => {
      const atual = String(a.ads ?? "").trim();
      if (atual === "" || (anterior !== null && atual === anterior)) return { ...a, ads: novo };
      return a;
    });
  }, [ads.status, ads.valorCampo]);
  const usarAdsDaApi = useCallback(() => {
    if (ads.valorCampo !== null) setAjustes((a) => ({ ...a, ads: ads.valorCampo }));
  }, [ads.valorCampo]);
  const adsOrigem = origemDoAds(ajustes.ads, ads);

  // Campo FULL: o custo do Full (faturamento do ML) entra sozinho, com a
  // mesma regra do ADS — nunca por cima do que a pessoa digitou.
  const full = useFullMercadoLivre({
    clienteSlug,
    clienteContaId,
    periodo,
    habilitado: mkt === "meli",
  });
  const ultimoFullDaApiRef = useRef(null);
  useEffect(() => {
    if (full.status !== "ok" || full.valorCampo === null) return;
    const anterior = ultimoFullDaApiRef.current;
    const novo = full.valorCampo;
    ultimoFullDaApiRef.current = novo;
    setAjustes((a) => {
      const atual = String(a.fullCost ?? "").trim();
      if (atual === "" || (anterior !== null && atual === anterior)) return { ...a, fullCost: novo };
      return a;
    });
  }, [full.status, full.valorCampo]);
  const usarFullDaApi = useCallback(() => {
    if (full.valorCampo !== null) setAjustes((a) => ({ ...a, fullCost: full.valorCampo }));
  }, [full.valorCampo]);
  const fullOrigem = origemDoFull(ajustes.fullCost, full);

  const abortRef = useRef(null);
  const contextoDoProcessamentoRef = useRef(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Trocou o cliente, a conta, o período ou o marketplace debaixo do
  // formulário: o resultado processado deixa de valer. Volta ao form.
  useEffect(() => {
    abortRef.current?.abort();
    setEstado("form");
    setProcessamento(null);
    setErro(null);
    setDuplicidade(null);
    setConfirmouDivergencia(false);
    setConfirmouSyncIncompleto(false);
    setEntregaSalva(null);
    setUsarUploadDeCustos(false);
    setArquivos(ARQUIVOS_INICIAIS);
    setFonteTrocaPendente(null);
    setManterCustosDoSync(false);
    setSalvarComoBase(false);
    setNomeBaseNova(null);
    setSalvamentoBase(SALVAMENTO_INICIAL);
    setBaseSalva(null);
  }, [clienteSlug, clienteContaId, periodo, mkt]);

  const competencia = processamento?.competencia || null;
  const divergente = competencia?.divergente === true;
  // Modo API: o backend diz se o sync cobre o mês inteiro. Incompleto não
  // impede gerar, mas exige confirmação antes de salvar.
  const syncIncompleto = modoApi && processamento?.sync?.completo === false;

  const setArquivo = useCallback((campo, file) => {
    setArquivos((a) => ({ ...a, [campo]: file || null }));
  }, []);
  const setAjuste = useCallback((campo, valor) => {
    setAjustes((a) => ({ ...a, [campo]: valor }));
  }, []);

  // A base cobre os custos quando foi encontrada E o usuário não pediu
  // explicitamente para enviar outra planilha.
  const baseCobreCustos = base.status === "encontrada" && !usarUploadDeCustos;
  const baseAindaResolvendo = base.status === "inativo" || base.status === "carregando";
  // Enquanto a base não resolve (ou resolve com erro/ambiguidade) o
  // processamento fica bloqueado e o card de custos NÃO aparece — não faz
  // sentido pedir upload sem saber se a base cobre. No modo API não há
  // upload de custos: a base já foi aplicada no sync.
  const custosBloqueiaVerificacao =
    !modoApi && (baseAindaResolvendo || base.status === "erro" || base.status === "ambigua");
  // Upload de custos obrigatório: sem base (ou com o override ligado).
  const custosObrigatorios = !modoApi && !custosBloqueiaVerificacao && !baseCobreCustos;

  const alternarUploadDeCustos = useCallback((ligar) => {
    setUsarUploadDeCustos((atual) => {
      const proximo = typeof ligar === "boolean" ? ligar : !atual;
      if (!proximo) {
        setArquivos((a) => ({ ...a, costs: null }));
        setSalvarComoBase(false);
      }
      return proximo;
    });
  }, []);

  // ── Modo API · custos ───────────────────────────────────────────────
  // A base, vista pelo backend do fechamento (status.base); sem ela (backend
  // antigo), a leitura de /base-vinculos.
  const baseDoStatus = statusApi.base;
  const baseApiConhecida = baseDoStatus ? true : base.status === "encontrada" || base.status === "ausente";
  const temBaseApi = baseDoStatus ? baseDoStatus.vinculada === true : base.status === "encontrada";
  const baseApi = temBaseApi
    ? baseDoStatus?.vinculada
      ? { id: baseDoStatus.id ?? null, slug: baseDoStatus.slug ?? null, nome: baseDoStatus.nome ?? null, atualizadaEm: baseDoStatus.atualizadaEm ?? null }
      : { ...base.base, atualizadaEm: null }
    : null;
  // A base mudou depois do sync (ou o sync rodou sem base): os custos gravados
  // não são os da base atual.
  const baseMudouDepoisDoSync = temBaseApi && baseDoStatus?.aplicadaNoSync === false;
  const custosOrigemApi = usarUploadDeCustos
    ? "upload"
    : baseSalva || (baseMudouDepoisDoSync && !manterCustosDoSync)
      ? "base"
      : "sync";
  // Salvar a planilha como base: só para conta SEM base. Com base, atualizar
  // é na tela Bases (pré-visualização + upsert controlado).
  const salvarBaseBloqueio = !baseApiConhecida ? "verificando" : temBaseApi || baseSalva ? "base_existente" : null;
  const salvaBaseAoProcessar =
    modoApi && usarUploadDeCustos && !!arquivos.costs && salvarComoBase && salvarBaseBloqueio === null;
  const nomeBase = nomeBaseNova ?? nomePadraoDaBase(clienteNome, clienteSlug);
  // Mexer na escolha apaga o erro da tentativa anterior (que fica à vista até lá).
  const definirSalvarComoBase = useCallback((ligar) => {
    setSalvarComoBase(!!ligar);
    setSalvamentoBase((atual) => (atual.estado === "erro" ? SALVAMENTO_INICIAL : atual));
  }, []);

  // Validação em ITENS: cada pendência aponta um campo, para o card certo
  // poder mostrar o próprio aviso em vez de uma lista solta no rodapé.
  const validacao = useMemo(() => {
    const itens = [];
    if (!marketplaceSuportado) {
      itens.push({ campo: "marketplace", mensagem: "Este marketplace ainda é processado no Financeiro legado." });
    }
    if (!clienteContaId) {
      itens.push({ campo: "contexto", mensagem: "Operação (conta) não resolvida no contexto." });
    }
    if (modoShopeeApi) {
      if (statusShopee.status === "carregando" || statusShopee.status === "inativo") {
        itens.push({ campo: "shopee", mensagem: "Verificando a autorização da conta na API Shopee." });
      } else if (statusShopee.status === "erro") {
        itens.push({ campo: "shopee", mensagem: statusShopee.erro?.message || "Não foi possível verificar a conta na API Shopee." });
      } else if (origemShopee === "shopee" && !statusShopee.appConfigurado) {
        // Extração gravada não precisa da Shopee: só a NOVA extração exige app e grant.
        itens.push({ campo: "shopee", mensagem: "O app ERP da Shopee não está configurado no servidor." });
      } else if (origemShopee === "shopee" && !statusShopee.autorizada) {
        itens.push({ campo: "shopee", mensagem: "A conta não está autorizada na Shopee (app ERP)." });
      }
    } else if (modoApi) {
      if (statusApi.status === "carregando" || statusApi.status === "inativo") {
        itens.push({ campo: "sync", mensagem: "Verificando os dados sincronizados da Central." });
      } else if (statusApi.status === "erro") {
        itens.push({ campo: "sync", mensagem: "Não foi possível verificar os dados sincronizados." });
      } else if (!statusApi.sincronizado) {
        itens.push({ campo: "sync", mensagem: "Este mês ainda não foi sincronizado. Use “Sincronizar agora”." });
      }
      if (sincronizacao.emAndamento) {
        itens.push({ campo: "sync", mensagem: "Aguarde a sincronização terminar para processar." });
      }
      if (usarUploadDeCustos && !arquivos.costs) {
        itens.push({ campo: "costs", mensagem: "Planilha de custos necessária." });
      } else if (usarUploadDeCustos && arquivos.costs.size > LIMITE_PLANILHA_CUSTOS) {
        itens.push({ campo: "costs", mensagem: "A planilha de custos passa do limite de 20 MB." });
      } else if (salvaBaseAoProcessar && !String(nomeBase).trim()) {
        itens.push({ campo: "costs", mensagem: "Dê um nome para a base de custos." });
      }
    } else {
      if (!arquivos.sales) {
        itens.push({ campo: "sales", mensagem: "Planilha de vendas necessária." });
      }
      if (custosBloqueiaVerificacao) {
        itens.push({
          campo: "costs",
          mensagem:
            baseAindaResolvendo
              ? "Aguardando a verificação da base de custos."
              : base.status === "ambigua"
                ? "Há mais de uma conta possível — resolva a operação para continuar."
                : "Não foi possível verificar a base de custos.",
        });
      } else if (custosObrigatorios && !arquivos.costs) {
        itens.push({ campo: "costs", mensagem: "Planilha de custos necessária." });
      }
    }
    return { ok: itens.length === 0, itens, problemas: itens.map((i) => i.mensagem) };
  }, [
    marketplaceSuportado,
    clienteContaId,
    modoApi,
    modoShopeeApi,
    statusShopee.status,
    statusShopee.erro,
    statusShopee.appConfigurado,
    statusShopee.autorizada,
    origemShopee,
    statusApi.status,
    statusApi.sincronizado,
    sincronizacao.emAndamento,
    usarUploadDeCustos,
    salvaBaseAoProcessar,
    nomeBase,
    arquivos.sales,
    arquivos.costs,
    custosObrigatorios,
    custosBloqueiaVerificacao,
    baseAindaResolvendo,
    base.status,
  ]);

  // `opcoes.custosDaBaseAtual`: reprocessar depois de corrigir custos NA BASE
  // (pendências, "+ Custo"). No modo API, os custos gravados no sync não têm
  // essa correção — então recalcula com a base atual. (Também chamado direto
  // como onClick: o evento não tem essa chave.)
  const processar = useCallback(async (opcoes) => {
    const custosDaBaseAtual = opcoes?.custosDaBaseAtual === true;
    if (!validacao.ok) {
      setErro({ mensagem: validacao.problemas[0], codigo: "validacao", status: 0 });
      return;
    }
    // API Shopee: um processamento por vez (o backend também recusa com 409).
    if (modoShopeeApi && abortRef.current && estadoRef.current === "processando") return;
    const extracaoUsada = origemShopee === "salva" ? ultimaExtracaoShopee?.id ?? null : null;
    const chaveShopee = modoShopeeApi
      ? JSON.stringify([clienteSlug, clienteContaId, periodo, origemShopee, extracaoUsada, ajustes.ads ?? "", ajustes.venforce ?? "", ajustes.affiliates ?? "", ajustes.fullCost ?? ""])
      : null;
    // "Refazer"/"Reprocessar" pede dados novos; o resto reaproveita a sessão.
    const forcar = opcoes?.forcar === true || custosDaBaseAtual;
    if (modoShopeeApi && !forcar && cacheShopeeRef.current.has(chaveShopee)) {
      contextoDoProcessamentoRef.current = { clienteSlug, clienteContaId, periodo, marketplace: mkt, fonteVendas };
      setErro(null);
      setProcessamento(cacheShopeeRef.current.get(chaveShopee));
      setEstado("preview");
      return;
    }
    abortRef.current?.abort();
    const controlador = new AbortController();
    abortRef.current = controlador;

    setEstado("processando");
    setErro(null);
    setDuplicidade(null);
    setConfirmouDivergencia(false);
    setConfirmouSyncIncompleto(false);
    setEntregaSalva(null);

    try {
      let resposta;
      if (modoShopeeApi) {
        // Os ajustes ENVIADOS ficam com o resultado: salvar manda exatamente
        // estes (o servidor recalcula e confere a impressão).
        const ajustesEnviados = { ...ajustes };
        resposta = await processarFechamentoShopeeApi(
          { clienteSlug, clienteContaId, periodo, ajustes: ajustesEnviados, origem: origemShopee, extracaoId: extracaoUsada },
          { signal: controlador.signal }
        );
        if (!controlador.signal.aborted) {
          const completo = { ...resposta, ajustesEnviados, processadoEm: new Date().toISOString() };
          cacheShopeeRef.current.set(chaveShopee, completo);
          // Nova extração gravada: a próxima vez usa ela (sem Shopee).
          if (origemShopee === "shopee") {
            if (resposta?.extracao?.id) {
              cacheShopeeRef.current.set(
                JSON.stringify([clienteSlug, clienteContaId, periodo, "salva", resposta.extracao.id, ajustes.ads ?? "", ajustes.venforce ?? "", ajustes.affiliates ?? "", ajustes.fullCost ?? ""]),
                completo
              );
            }
            setOrigemShopeeEscolhida(null);
            statusShopee.recarregar?.();
          }
          resposta = completo;
        }
      } else if (modoApi) {
        let custosOrigem =
          custosDaBaseAtual && temBaseApi && custosOrigemApi === "sync" ? "base" : custosOrigemApi;
        if (salvaBaseAoProcessar) {
          // 1º grava a planilha como base da conta (base + custos + vínculo,
          // atômico). Falhou: nada foi gravado, o arquivo fica escolhido e o
          // erro aparece no card de custos — sem processar com outra origem.
          setSalvamentoBase({ estado: "salvando", mensagem: null, base: null });
          const nome = String(nomeBase).trim();
          try {
            const r = await importarBaseDeCustos(
              { arquivo: arquivos.costs, nomeBase: nome, marketplace: "meli", clienteId, clienteContaId },
              { signal: controlador.signal }
            );
            const nova = { id: r?.vinculo?.base_id ?? null, slug: r?.base ?? null, nome };
            setBaseSalva(nova);
            setSalvamentoBase({ estado: "salvo", mensagem: null, base: { ...nova, total: r?.total ?? null } });
            // A planilha agora É a base: processa com a base vinculada atual.
            setUsarUploadDeCustos(false);
            setSalvarComoBase(false);
            setArquivos((a) => ({ ...a, costs: null }));
            base.recarregar?.();
            statusApi.recarregar?.();
            custosOrigem = "base";
          } catch (err) {
            if (err?.name === "AbortError") return;
            setSalvamentoBase({ estado: "erro", mensagem: err?.message || "Não foi possível salvar a base.", base: null });
            setProcessamento(null);
            setEstado("form");
            return;
          }
          if (controlador.signal.aborted) return;
        }
        resposta = await processarFechamentoApi(
          {
            clienteSlug,
            clienteContaId,
            periodo,
            ajustes,
            custosOrigem,
            arquivoCustos: custosOrigem === "upload" ? arquivos.costs : null,
          },
          { signal: controlador.signal }
        );
      } else {
        const form = new FormData();
        form.append("sales", arquivos.sales);
        form.append("marketplace", mkt);
        if (clienteSlug) form.append("cliente_slug", clienteSlug);
        if (clienteContaId) form.append("clienteContaId", String(clienteContaId));
        if (periodo) form.append("periodo", periodo);
        // Custos: só sobe arquivo quando NÃO é a base vinculada que cobre. Sem
        // arquivo e com base disponível, o backend resolve os custos da base.
        if (arquivos.costs) form.append("costs", arquivos.costs);
        if (mkt === "shopee" && arquivos.ordersAll) form.append("ordersAll", arquivos.ordersAll);
        form.append("ads", String(ajustes.ads || "0"));
        form.append("venforce", String(ajustes.venforce || "0"));
        form.append("affiliates", String(ajustes.affiliates || "0"));
        // FULL: Mercado Livre e Shopee (manual na Shopee). Custos adicionais: só MELI.
        if (mkt === "meli" || mkt === "shopee") form.append("fullCost", String(ajustes.fullCost || "0"));
        if (mkt === "meli") form.append("additionalCosts", String(ajustes.additionalCosts || "0"));
        resposta = await processarFechamento(form, { signal: controlador.signal });
      }
      if (controlador.signal.aborted) return;
      contextoDoProcessamentoRef.current = { clienteSlug, clienteContaId, periodo, marketplace: mkt, fonteVendas };
      setProcessamento(resposta);
      setEstado("preview");
    } catch (err) {
      if (err?.name === "AbortError") return;
      // Reprocessamento que falhou não deixa o resultado ANTERIOR na tela
      // como se fosse o atual.
      setProcessamento(null);
      setErro(normalizarErro(err));
      setEstado("form");
    }
  }, [validacao, arquivos, mkt, clienteSlug, clienteId, clienteContaId, periodo, ajustes, modoApi, modoShopeeApi, fonteVendas, custosOrigemApi, temBaseApi, salvaBaseAoProcessar, nomeBase, base, statusApi, origemShopee, ultimaExtracaoShopee, statusShopee.recarregar]);

  // Voltar aos arquivos/ajustes SEM perder o que foi escolhido (trocar a
  // planilha de custos, corrigir um ajuste). O resultado processado deixa de
  // valer — Processar de novo gera o novo.
  const voltarAoFormulario = useCallback(() => {
    abortRef.current?.abort();
    setProcessamento(null);
    setErro(null);
    setDuplicidade(null);
    setConfirmouDivergencia(false);
    setConfirmouSyncIncompleto(false);
    setEntregaSalva(null);
    setEstado("form");
  }, []);

  const salvar = useCallback(
    async ({ substituir = false } = {}) => {
      if (!processamento) return;
      // API Shopee: o SERVIDOR monta e grava o entregável (recalcula da
      // extração gravada e confere a impressão do que está na tela). Mesmo
      // fluxo de duplicidade/substituir do Mercado Livre.
      if (modoShopeeApi) {
        const ctxShopee = contextoDoProcessamentoRef.current;
        if (!ctxShopee || ctxShopee.clienteSlug !== clienteSlug || ctxShopee.clienteContaId !== clienteContaId || ctxShopee.periodo !== periodo) {
          setErro({ mensagem: "O contexto mudou desde o processamento. Processe novamente.", codigo: "contexto", status: 0 });
          setEstado("form");
          return;
        }
        if (!processamento.extracao?.id || !processamento.resultadoSha256) {
          setErro({ mensagem: processamento.avisoPersistencia?.mensagem || "Este resultado não tem extração gravada; processe de novo antes de salvar.", codigo: "shopee_sem_extracao", status: 0 });
          return;
        }
        abortRef.current?.abort();
        const controladorShopee = new AbortController();
        abortRef.current = controladorShopee;
        setEstado("salvando");
        setErro(null);
        try {
          const r = await salvarFechamentoShopeeApi(
            {
              clienteSlug,
              clienteContaId,
              periodo,
              ajustes: processamento.ajustesEnviados || ajustes,
              extracaoId: processamento.extracao.id,
              resultadoSha256: processamento.resultadoSha256,
              substituir,
            },
            { signal: controladorShopee.signal }
          );
          if (controladorShopee.signal.aborted) return;
          const entrega = r?.entrega || null;
          setEntregaSalva(entrega);
          setDuplicidade(null);
          setEstado("salvo");
          onSalvo?.(entrega);
          return entrega;
        } catch (err) {
          if (err?.name === "AbortError") return;
          if (err instanceof FechamentoApiError && err.codigo === "ENTREGA_JA_EXISTE") {
            setDuplicidade({ entregaId: err.entregaId, publicado: err.publicado });
            setEstado("preview");
            return;
          }
          setErro(normalizarErro(err));
          setEstado("preview");
          return;
        }
      }
      if (divergente && !confirmouDivergencia && !substituir) {
        setErro({ mensagem: "Confirme a divergência de competência antes de salvar.", codigo: "divergencia", status: 0 });
        return;
      }
      if (syncIncompleto && !confirmouSyncIncompleto && !substituir) {
        setErro({ mensagem: "Confirme que o fechamento usa dados sincronizados incompletos antes de salvar.", codigo: "sync_incompleto", status: 0 });
        return;
      }
      const ctx = contextoDoProcessamentoRef.current;
      if (
        !ctx ||
        ctx.clienteSlug !== clienteSlug ||
        ctx.clienteContaId !== clienteContaId ||
        ctx.periodo !== periodo ||
        ctx.marketplace !== mkt ||
        ctx.fonteVendas !== fonteVendas
      ) {
        setErro({ mensagem: "O contexto mudou desde o processamento. Processe novamente.", codigo: "contexto", status: 0 });
        setEstado("form");
        return;
      }

      abortRef.current?.abort();
      const controlador = new AbortController();
      abortRef.current = controlador;
      setEstado("salvando");
      setErro(null);

      const payload = montarPayloadFechamento({
        processamento,
        clienteSlug,
        clienteNome,
        periodo,
        marketplace: mkt,
        ajustes,
        fonteVendas,
        baseSalva,
        adsOrigem: adsOrigem === "mercado_ads"
          ? { origem: "mercado_ads", consultadoEm: ads.dados?.consultadoEm || null }
          : adsOrigem === "manual" ? { origem: "manual" } : null,
        fullCostOrigem: fullOrigem === "ml_billing"
          ? {
              origem: "ml_billing",
              consultadoEm: full.dados?.consultadoEm || null,
              definitivo: full.dados?.definitivo === true,
              componentes: (full.dados?.componentes || []).map(({ grupo, valor }) => ({ grupo, valor })),
            }
          : fullOrigem === "manual" ? { origem: "manual" } : null,
      });

      // Substituir NÃO pode apagar a apresentação (destaques/prioridades) que
      // já foi escrita na entrega existente: ela é levada para o novo payload.
      // Só texto manual — os números são os do processamento atual.
      if (substituir && duplicidade?.entregaId) {
        try {
          const existente = await buscarEntrega(duplicidade.entregaId, { signal: controlador.signal });
          const apresentacao = existente?.entrega?.payload_json?.entrega;
          if (apresentacao && typeof apresentacao === "object") payload.entrega = apresentacao;
        } catch (err) {
          if (err?.name === "AbortError") return;
          /* sem a apresentação anterior, segue sem ela */
        }
      }

      const body = {
        tipo: "fechamento_mensal",
        titulo: payload.titulo,
        periodo,
        cliente_slug: clienteSlug,
        cliente_conta_id: clienteContaId,
        status: "rascunho",
        payload_json: payload,
        origem_tipo: "fechamento_financeiro",
        ...(substituir ? { substituir: true } : {}),
      };

      try {
        const entrega = await salvarEntregaFechamento(body, { signal: controlador.signal });
        if (controlador.signal.aborted) return;
        setEntregaSalva(entrega);
        setDuplicidade(null);
        setEstado("salvo");
        onSalvo?.(entrega);
        // "Salvar e publicar" precisa do id da entrega recém-gravada.
        return entrega;
      } catch (err) {
        if (err?.name === "AbortError") return;
        if (err instanceof FechamentoApiError && err.codigo === "ENTREGA_JA_EXISTE") {
          setDuplicidade({ entregaId: err.entregaId, publicado: err.publicado });
          setEstado("preview");
          return;
        }
        setErro(normalizarErro(err));
        setEstado("preview");
      }
    },
    [processamento, modoShopeeApi, divergente, confirmouDivergencia, syncIncompleto, confirmouSyncIncompleto, clienteSlug, clienteNome, clienteContaId, periodo, mkt, fonteVendas, baseSalva, ajustes, onSalvo, duplicidade, adsOrigem, ads.dados, fullOrigem, full.dados]
  );

  const substituir = useCallback(() => salvar({ substituir: true }), [salvar]);

  // Há trabalho que uma troca de competência jogaria fora? Arquivos
  // escolhidos, ajustes digitados ou um resultado processado.
  const temArquivo = !!(arquivos.sales || arquivos.costs || arquivos.ordersAll);
  // O ADS e o FULL que a API preencheu sozinha não são trabalho da pessoa:
  // a troca de competência traz os do mês novo.
  const temAjuste = Object.entries(ajustes).some(
    ([campo, v]) =>
      String(v ?? "").trim() !== "" &&
      !(campo === "ads" && adsOrigem === "mercado_ads") &&
      !(campo === "fullCost" && fullOrigem === "ml_billing")
  );
  const temResultado = !!processamento && estado !== "form" && estado !== "processando";
  const trabalho = useMemo(
    () => ({
      temTrabalho: temArquivo || temAjuste || !!processamento || estado === "processando",
      temResultado,
      processadoNaoSalvo: temResultado && estado !== "salvo",
    }),
    [temArquivo, temAjuste, processamento, estado, temResultado]
  );

  // Trocar a origem descarta arquivo escolhido e resultado (o que cada origem
  // gera não se aproveita da outra). Os ajustes digitados ficam.
  const trocaDescartaTrabalho = temArquivo || estado === "processando" || trabalho.processadoNaoSalvo;
  const aplicarFonte = useCallback((nova) => {
    abortRef.current?.abort();
    if (mkt === "shopee") setFonteShopee(nova);
    else setFonte(nova);
    setFonteTrocaPendente(null);
    setEstado("form");
    setProcessamento(null);
    setErro(null);
    setDuplicidade(null);
    setConfirmouDivergencia(false);
    setConfirmouSyncIncompleto(false);
    setEntregaSalva(null);
    setArquivos(ARQUIVOS_INICIAIS);
    setUsarUploadDeCustos(false);
    setSalvarComoBase(false);
    setSalvamentoBase(SALVAMENTO_INICIAL);
    setManterCustosDoSync(false);
  }, [mkt]);
  const definirFonte = useCallback(
    (nova) => {
      if (mkt !== "meli" && mkt !== "shopee") return;
      if (nova === (mkt === "shopee" ? fonteShopee : fonte)) return;
      if (trocaDescartaTrabalho) {
        setFonteTrocaPendente(nova);
        return;
      }
      aplicarFonte(nova);
    },
    [mkt, fonte, fonteShopee, trocaDescartaTrabalho, aplicarFonte]
  );
  const confirmarTrocaFonte = useCallback(() => {
    if (fonteTrocaPendente) aplicarFonte(fonteTrocaPendente);
  }, [fonteTrocaPendente, aplicarFonte]);
  const cancelarTrocaFonte = useCallback(() => setFonteTrocaPendente(null), []);

  const resetar = useCallback(() => {
    abortRef.current?.abort();
    setEstado("form");
    setProcessamento(null);
    setErro(null);
    setDuplicidade(null);
    setConfirmouDivergencia(false);
    setConfirmouSyncIncompleto(false);
    setEntregaSalva(null);
    setArquivos(ARQUIVOS_INICIAIS);
    setUsarUploadDeCustos(false);
    setSalvarComoBase(false);
  }, []);

  return {
    estado,
    trabalho,
    marketplace: mkt,
    marketplaceSuportado,
    fonteVendas,
    modoApi,
    modoShopeeApi,
    statusShopee,
    // API Shopee: "salva" (extração gravada, sem Shopee) | "shopee" (nova extração)
    origemShopee,
    ultimaExtracaoShopee,
    definirOrigemShopee: setOrigemShopeeEscolhida,
    definirFonte,
    fonteTrocaPendente,
    confirmarTrocaFonte,
    cancelarTrocaFonte,
    statusApi,
    sincronizacao,
    arquivos, setArquivo,
    ajustes, setAjuste,
    ads, adsOrigem, usarAdsDaApi,
    full, fullOrigem, usarFullDaApi,
    base,
    baseCobreCustos,
    custosObrigatorios,
    usarUploadDeCustos,
    alternarUploadDeCustos,
    // Modo API · custos
    custosApi: {
      origem: custosOrigemApi,
      temBase: temBaseApi,
      baseConhecida: baseApiConhecida,
      base: baseApi,
      baseMudouDepoisDoSync,
      manterCustosDoSync,
      definirManterCustosDoSync: setManterCustosDoSync,
      salvarComoBase,
      definirSalvarComoBase: definirSalvarComoBase,
      salvarBaseBloqueio,
      nomeBase,
      definirNomeBase: setNomeBaseNova,
      salvamentoBase,
      baseSalva,
      // Falha do processamento sobre os custos (planilha grande, inválida…).
      erro: modoApi && erro && CODIGOS_ERRO_CUSTOS.has(erro.codigo) ? erro.mensagem : null,
    },
    validacao,
    processamento,
    competencia,
    divergente,
    confirmouDivergencia,
    confirmarDivergencia: () => setConfirmouDivergencia(true),
    syncIncompleto,
    confirmouSyncIncompleto,
    confirmarSyncIncompleto: () => setConfirmouSyncIncompleto(true),
    erro,
    limparErro: () => setErro(null),
    duplicidade,
    entregaSalva,
    processar,
    // Reprocessar = o MESMO processamento, com os arquivos/ajustes atuais
    // (ex.: depois de corrigir a base vinculada). Nenhum endpoint novo.
    reprocessar: () => processar({ forcar: true }),
    // Depois de corrigir custos na base (pendências / "+ Custo").
    reprocessarComBaseAtual: () => processar({ custosDaBaseAtual: true }),
    voltarAoFormulario,
    salvar,
    substituir,
    resetar,
  };
}
