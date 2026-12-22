// HTTP de cupons (ML + Shopee): leitura + escrita em dois passos
// (preparar → executar).
// O controller resolve a Conta no servidor (cuponsConta), valida filtros e
// delega ao serviço do marketplace da conta/operacoes. Serviços, conta,
// operações e adaptadores têm defaults PREGUIÇOSOS: este módulo (e o router)
// precisa carregar mesmo quando os arquivos dos adaptadores/serviços ainda não
// existem (testes injetam falsos; produção resolve no 1º uso).
//
// Sem carteira (ADENDO D2): este controller NÃO consulta carteira nem
// req.contaAutorizada — decisão do Vitor, não é falha.
// Flag CUPONS_ESCRITA_HABILITADA é checada PRIMEIRO em preparar/executar,
// antes de resolver conta/ler marketplace/tocar o banco.
const {
  CuponsError,
  ERROS,
  AUDIENCIAS,
  resumir,
  escritaHabilitada,
  aplicarRegraEscritaMl,
} = require("../services/cupons/cuponsModelo");

const STATUS_FILTRO = new Set(["agendado", "ativo", "encerrado", "excluido", "desconhecido"]);
const TIPO_FILTRO = new Set(["valor", "percentual"]);
const BUSCA_MAX = 80;
const AVISO_LEITURA_IDS =
  "Não foi possível conferir quais cupons foram criados pela VenForce (informação apenas de exibição).";
const AVISO_DESEMPENHO_SHOPEE = "Período indisponível na Shopee: só o acumulado do cupom.";

// Valores de log em uma linha só, curtos e sem quebra.
function paraLog(valor, vazio = "-") {
  if (valor === undefined || valor === null || valor === "") return vazio;
  return String(valor).replace(/[\s\x00-\x1f\x7f]+/g, "_").slice(0, 64);
}

function ehCuponsError(err) {
  return Boolean(err) && (err.name === "CuponsError" || err instanceof CuponsError);
}

// status/tipo: ausente, vazio ou "todos" = sem filtro; fora do domínio = 400.
function filtroDeOpcao(valor, campo, permitidos) {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== "string") throw new CuponsError("PARAMETRO_INVALIDO", { campo });
  const limpo = valor.trim();
  if (limpo === "" || limpo === "todos") return null;
  if (!permitidos.has(limpo)) throw new CuponsError("PARAMETRO_INVALIDO", { campo });
  return limpo;
}

// busca: trim, no máximo 80 caracteres, case-insensitive (compara por
// substring literal em nome/codigo — sem regex, então caracteres especiais e
// HTML são só texto).
function normalizarBusca(valor) {
  if (valor === undefined || valor === null) return "";
  if (typeof valor !== "string") throw new CuponsError("PARAMETRO_INVALIDO", { campo: "busca" });
  return valor.trim().slice(0, BUSCA_MAX).toLowerCase();
}

// audiencia: ausente, vazio ou "todos_os_tipos" = sem filtro; "todos" É uma
// audiência (cupom comum) e filtra por ela; fora de AUDIENCIAS = 400.
function filtroAudiencia(valor) {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== "string") throw new CuponsError("PARAMETRO_INVALIDO", { campo: "audiencia" });
  const limpo = valor.trim();
  if (limpo === "" || limpo === "todos_os_tipos") return null;
  if (!AUDIENCIAS.includes(limpo)) throw new CuponsError("PARAMETRO_INVALIDO", { campo: "audiencia" });
  return limpo;
}

// exclusivo: "sim"|"nao"; ausente/vazio = sem filtro; outro valor = 400.
function filtroExclusivo(valor) {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== "string") throw new CuponsError("PARAMETRO_INVALIDO", { campo: "exclusivo" });
  const limpo = valor.trim();
  if (limpo === "") return null;
  if (limpo !== "sim" && limpo !== "nao") throw new CuponsError("PARAMETRO_INVALIDO", { campo: "exclusivo" });
  return limpo === "sim";
}

// Contagem por audiência dos cupons NÃO filtrados (chave sem_informacao para
// audiencia null). Mesmas chaves de AUDIENCIAS, sempre presentes (zero incluso).
function contarAudiencias(cupons = []) {
  const contagem = {};
  for (const audiencia of AUDIENCIAS) contagem[audiencia] = 0;
  contagem.sem_informacao = 0;
  for (const cupom of cupons) {
    const valor = cupom && typeof cupom === "object" ? cupom.audiencia : null;
    if (valor === null || valor === undefined || valor === "") contagem.sem_informacao += 1;
    else if (Object.prototype.hasOwnProperty.call(contagem, valor) && valor !== "sem_informacao") contagem[valor] += 1;
    else contagem.desconhecida += 1;
  }
  return contagem;
}

function passaFiltro(cupom, { statusFiltro, tipoFiltro, busca, audienciaFiltro, exclusivoFiltro }) {
  if (!cupom || typeof cupom !== "object") return false;
  if (statusFiltro && cupom.status_exibicao !== statusFiltro) return false;
  if (tipoFiltro && cupom.tipo !== tipoFiltro) return false;
  if (audienciaFiltro && cupom.audiencia !== audienciaFiltro) return false;
  // exclusivo "nao" exige false estrito: exclusivo null é desconhecido, não "não exclusivo".
  if (exclusivoFiltro !== null && cupom.exclusivo_minha_pagina !== exclusivoFiltro) return false;
  if (busca) {
    const nome = typeof cupom.nome === "string" ? cupom.nome.toLowerCase() : "";
    const codigo = typeof cupom.codigo === "string" ? cupom.codigo.toLowerCase() : "";
    if (!nome.includes(busca) && !codigo.includes(busca)) return false;
  }
  return true;
}

function usuarioDeReq(req) {
  const u = req && req.user && typeof req.user === "object" ? req.user : {};
  return {
    id: u.id !== undefined ? u.id : null,
    email: u.email || null,
    nome: u.nome || u.name || null,
  };
}

function corpoDeReq(req) {
  const corpo = req && req.body;
  return corpo && typeof corpo === "object" && !Array.isArray(corpo) ? corpo : {};
}

function createCuponsController({
  conta,
  servicos,
  operacoes,
  adaptadores,
  logger = console,
} = {}) {
  let _conta = conta || null;
  const _servicos = servicos && typeof servicos === "object" ? { ...servicos } : {};
  let _operacoes = operacoes || null;
  const _adaptadores = adaptadores && typeof adaptadores === "object" ? { ...adaptadores } : {};

  function contaAtual() {
    if (!_conta) _conta = require("../services/cupons/cuponsConta").cuponsConta;
    return _conta;
  }

  function operacoesAtuais() {
    if (!_operacoes) _operacoes = require("../services/cupons/cuponsOperacoes").cuponsOperacoes;
    return _operacoes;
  }

  // Serviço de LEITURA do marketplace da Conta; null = marketplace não suportado.
  function servicoDe(marketplace) {
    if (marketplace !== "meli" && marketplace !== "shopee") return null;
    if (!_servicos[marketplace]) {
      if (marketplace === "meli") {
        _servicos.meli = require("../services/cupons/cuponsMlService").cuponsMlService;
      } else {
        _servicos.shopee = require("../services/cupons/cuponsShopeeService").cuponsShopeeService;
      }
    }
    return _servicos[marketplace];
  }

  // Serviço de desempenho por período do ML (arquivo separado da leitura;
  // testes podem injetar via servicos.meliDesempenho ou servicos.meli.desempenho).
  let _desempenhoMlPadrao = null;
  function servicoDesempenhoMl() {
    if (_servicos.meliDesempenho && typeof _servicos.meliDesempenho.desempenho === "function") {
      return _servicos.meliDesempenho;
    }
    if (_servicos.meli && typeof _servicos.meli.desempenho === "function") {
      return _servicos.meli;
    }
    if (!_desempenhoMlPadrao) {
      _desempenhoMlPadrao = require("../services/cupons/cuponsMlDesempenho").cuponsMlDesempenho;
    }
    return _desempenhoMlPadrao;
  }

  // Adaptador de ESCRITA do marketplace (campos estáticos do status); null se suporte ausente.
  function adaptadorDe(marketplace) {
    if (marketplace !== "meli" && marketplace !== "shopee") return null;
    if (!_adaptadores[marketplace]) {
      if (marketplace === "meli") {
        const mod = require("../services/cupons/cuponsMlEscrita");
        _adaptadores.meli = mod && mod.cuponsMlEscrita ? mod.cuponsMlEscrita : null;
      } else {
        const mod = require("../services/cupons/cuponsShopeeEscrita");
        _adaptadores.shopee = mod && mod.cuponsShopeeEscrita ? mod.cuponsShopeeEscrita : null;
      }
    }
    return _adaptadores[marketplace] || null;
  }

  function camposEscrita(marketplace) {
    let adaptador = null;
    try {
      adaptador = adaptadorDe(marketplace);
    } catch (_err) {
      adaptador = null;
    }
    if (!adaptador || typeof adaptador !== "object") return null;
    const ed = adaptador.CAMPOS_EDITAVEIS && typeof adaptador.CAMPOS_EDITAVEIS === "object"
      ? adaptador.CAMPOS_EDITAVEIS
      : {};
    return {
      campos_criar: Array.isArray(adaptador.CAMPOS_CRIAR) ? adaptador.CAMPOS_CRIAR.map(String) : [],
      campos_editaveis: {
        agendado: Array.isArray(ed.agendado) ? ed.agendado.map(String) : [],
        ativo: Array.isArray(ed.ativo) ? ed.ativo.map(String) : [],
      },
    };
  }

  async function idsParaRegraMl(clienteContaId) {
    try {
      const resultado = await operacoesAtuais().idsCriadosPelaVenforce(clienteContaId);
      if (resultado instanceof Set) {
        return { ids: new Set([...resultado].map((x) => String(x))), aviso: null };
      }
      if (Array.isArray(resultado)) {
        return { ids: new Set(resultado.map((x) => String(x))), aviso: null };
      }
      return { ids: new Set(), aviso: AVISO_LEITURA_IDS };
    } catch (_err) {
      return { ids: new Set(), aviso: AVISO_LEITURA_IDS };
    }
  }

  function comRegraMl(cupom, ids) {
    if (!cupom || typeof cupom !== "object") return cupom;
    return aplicarRegraEscritaMl(cupom, { criadoPelaVenforce: ids.has(String(cupom.id)) });
  }

  function emitir(nivel, linha) {
    const escrever = logger && typeof logger[nivel] === "function" ? logger[nivel] : logger && logger.log;
    if (typeof escrever === "function") escrever.call(logger, linha);
  }

  function contexto(req) {
    const params = req.params || {};
    return {
      conta: paraLog(params.clienteContaId, "?"),
      user: paraLog(req.user && req.user.id, "?"),
    };
  }

  // Log de erro só com op/conta/user/code: nunca mensagem crua, corpo ou stack.
  function logarErro(op, req, err) {
    const c = contexto(req);
    const code = ehCuponsError(err) ? paraLog(err.code, "ERRO_INTERNO") : "ERRO_INTERNO";
    emitir("error", `[Cupons] op=${op} conta=${c.conta} user=${c.user} code=${code}`);
  }

  function responderErro(res, err) {
    if (ehCuponsError(err)) {
      const corpo = typeof err.toJSON === "function"
        ? err.toJSON()
        : { ok: false, code: err.code, erro: err.message };
      const status = Number.isInteger(err.status) ? err.status : 500;
      if (err.code === "ESCRITA_INCERTA" && err.operacaoId !== undefined && err.operacaoId !== null) {
        corpo.operacaoId = err.operacaoId;
      }
      return res.status(status).json(corpo);
    }
    return res.status(500).json({ ok: false, erro: "Erro interno." });
  }

  async function executar(req, res, op, acao) {
    try {
      const corpo = await acao();
      return res.status(200).json(corpo);
    } catch (err) {
      logarErro(op, req, err);
      return responderErro(res, err);
    }
  }

  function respostaNaoSuportada(contaResolvida) {
    return {
      ok: true,
      clienteContaId: contaResolvida.id,
      marketplace: contaResolvida.marketplace,
      suportado: false,
      pronto: false,
      code: "CONTA_NAO_SUPORTADA",
      mensagem: ERROS.CONTA_NAO_SUPORTADA[1],
    };
  }

  // GET /contas/:clienteContaId/status
  async function status(req, res) {
    return executar(req, res, "status", async () => {
      const contaResolvida = await contaAtual().resolverConta(req.params.clienteContaId);
      const escrita_habilitada = escritaHabilitada();
      const servico = servicoDe(contaResolvida.marketplace);
      if (!servico) {
        return {
          ...respostaNaoSuportada(contaResolvida),
          escrita_habilitada,
          escrita: null,
        };
      }
      const retorno = await servico.status(contaResolvida);
      const dados = retorno && typeof retorno === "object" ? retorno : {};
      return {
        ok: true,
        clienteContaId: contaResolvida.id,
        ...dados,
        escrita_habilitada,
        escrita: camposEscrita(contaResolvida.marketplace),
      };
    });
  }

  // GET /contas/:clienteContaId/cupons?status=&tipo=&busca=&audiencia=&exclusivo=
  async function listar(req, res) {
    return executar(req, res, "listar", async () => {
      const query = req.query || {};
      const statusFiltro = filtroDeOpcao(query.status, "status", STATUS_FILTRO);
      const tipoFiltro = filtroDeOpcao(query.tipo, "tipo", TIPO_FILTRO);
      const audienciaFiltro = filtroAudiencia(query.audiencia);
      const exclusivoFiltro = filtroExclusivo(query.exclusivo);
      const busca = normalizarBusca(query.busca);

      const contaResolvida = await contaAtual().resolverConta(req.params.clienteContaId);
      const servico = servicoDe(contaResolvida.marketplace);
      if (!servico) throw new CuponsError("CONTA_NAO_SUPORTADA");

      const retorno = await servico.listar(contaResolvida);
      const brutos = Array.isArray(retorno && retorno.cupons) ? retorno.cupons : [];
      const avisos = Array.isArray(retorno && retorno.avisos) ? [...retorno.avisos] : [];

      let todos = brutos;
      if (contaResolvida.marketplace === "meli") {
        const { ids, aviso } = await idsParaRegraMl(contaResolvida.id);
        if (aviso) avisos.push(aviso);
        todos = brutos.map((cupom) => comRegraMl(cupom, ids));
      }

      const filtrados = todos.filter((cupom) => passaFiltro(cupom, {
        statusFiltro, tipoFiltro, busca, audienciaFiltro, exclusivoFiltro,
      }));
      return {
        ok: true,
        clienteContaId: contaResolvida.id,
        marketplace: contaResolvida.marketplace,
        cupons: filtrados,
        resumo: resumir(filtrados),
        resumoTotal: resumir(todos),
        audiencias: contarAudiencias(todos),
        avisos,
        truncado: Boolean(retorno && retorno.truncado === true),
      };
    });
  }

  // GET /contas/:clienteContaId/cupons/:cupomId
  async function detalhe(req, res) {
    return executar(req, res, "detalhe", async () => {
      const contaResolvida = await contaAtual().resolverConta(req.params.clienteContaId);
      const servico = servicoDe(contaResolvida.marketplace);
      if (!servico) throw new CuponsError("CONTA_NAO_SUPORTADA");
      const retorno = await servico.detalhe(contaResolvida, req.params.cupomId);
      let cupom = retorno && retorno.cupom !== undefined ? retorno.cupom : null;
      const avisos = [];
      if (contaResolvida.marketplace === "meli" && cupom && typeof cupom === "object") {
        const { ids, aviso } = await idsParaRegraMl(contaResolvida.id);
        if (aviso) avisos.push(aviso);
        cupom = comRegraMl(cupom, ids);
      }
      return {
        ok: true,
        clienteContaId: contaResolvida.id,
        marketplace: contaResolvida.marketplace,
        cupom,
        avisos,
      };
    });
  }

  // GET /contas/:clienteContaId/desempenho?de=YYYY-MM-DD&ate=YYYY-MM-DD
  // Leitura: NÃO depende de CUPONS_ESCRITA_HABILITADA. Shopee responde
  // disponivel:false sem chamada externa; outro marketplace é CONTA_NAO_SUPORTADA.
  async function desempenho(req, res) {
    return executar(req, res, "desempenho", async () => {
      const query = req.query || {};
      const { validarPeriodo } = require("../services/cupons/cuponsMlDesempenho");
      const periodo = validarPeriodo({ de: query.de, ate: query.ate });
      const contaResolvida = await contaAtual().resolverConta(req.params.clienteContaId);
      if (contaResolvida.marketplace === "shopee") {
        return {
          ok: true,
          marketplace: "shopee",
          disponivel: false,
          periodo,
          por_cupom: {},
          total: null,
          parcial: false,
          avisos: [AVISO_DESEMPENHO_SHOPEE],
        };
      }
      if (contaResolvida.marketplace !== "meli") throw new CuponsError("CONTA_NAO_SUPORTADA");
      // Diagnóstico ao vivo só para admin (?diagnostico=1). Não-admin (ou sem
      // o parâmetro) recebe a resposta normal e pode usar o cache.
      const pedidoDesempenho = { de: periodo.de, ate: periodo.ate };
      if (query.diagnostico === "1" && req.user && req.user.role === "admin") {
        pedidoDesempenho.diagnostico = true;
      }
      return servicoDesempenhoMl().desempenho(contaResolvida, pedidoDesempenho);
    });
  }

  // POST /contas/:clienteContaId/preparar
  async function preparar(req, res) {
    return executar(req, res, "preparar", async () => {
      if (!escritaHabilitada()) throw new CuponsError("ESCRITA_DESABILITADA");
      const corpo = corpoDeReq(req);
      const contaResolvida = await contaAtual().resolverConta(req.params.clienteContaId);
      return operacoesAtuais().preparar({
        user: usuarioDeReq(req),
        contaResolvida,
        acao: corpo.acao,
        cupomId: corpo.cupomId,
        valores: corpo.valores,
      });
    });
  }

  // POST /contas/:clienteContaId/executar
  async function executarOperacao(req, res) {
    return executar(req, res, "executar", async () => {
      if (!escritaHabilitada()) throw new CuponsError("ESCRITA_DESABILITADA");
      const corpo = corpoDeReq(req);
      const contaResolvida = await contaAtual().resolverConta(req.params.clienteContaId);
      return operacoesAtuais().executar({
        user: usuarioDeReq(req),
        contaResolvida,
        operacaoId: corpo.operacaoId,
        fingerprint: corpo.fingerprint,
        idempotencyKey: corpo.idempotencyKey,
        confirmacaoReforcada: corpo.confirmacaoReforcada,
      });
    });
  }

  return { status, listar, detalhe, desempenho, preparar, executar: executarOperacao };
}

module.exports = { createCuponsController };
