// server/routes/pedidosSellerPublicRoutes.js
// -----------------------------------------------------------------------------
// Link do seller (upagem ML) — rotas PÚBLICAS, sem login. O seller abre
// /pedido-seller.html?token=... e responde custo, estoque, código de barras,
// medidas da caixa e a ficha técnica. Mesmo padrão de /public/entregas/:token
// (entregasClienteRoutes.js): o token de 64 hex é a única credencial.
//
//   GET  /public/pedidos-seller/:token
//   POST /public/pedidos-seller/:token/responder
//
// Limitador em memória (por processo, como o da troca de senha em
// meRoutes.js): por IP, 600 chamadas a cada 15 min nas duas rotas e 20
// respostas 404 (token errado) a cada 15 min. PREMISSA: o serviço roda em UM
// processo (Render, 1 instância, WEB_CONCURRENCY=1); com mais instâncias as
// contagens não se somam e o limite precisa de armazenamento compartilhado.
//
// Corpo: o index.js monta `parserCorpo` (express.json de 512 KB) em
// /public/pedidos-seller ANTES do express.json global de 20 MB, então o
// limite vale por bytes lidos, com ou sem Content-Length (chunked).
// As respostas NÃO vão para os rascunhos aqui: a operação revisa e aplica.
// -----------------------------------------------------------------------------
const express = require("express");
const ctrl = require("../controllers/meliPedidosSellerController");

const router = express.Router();

const JANELA_MS = 15 * 60 * 1000;
const MAX_CHAMADAS = 600; // cada campo salvo é uma chamada; a ficha técnica tem dezenas por produto
const MAX_NAO_ENCONTRADOS = 20;
const MAX_IPS = 10000;
const MAX_CHAMADAS_SOCKET = 6000; // sem cabeçalho confiável: todos dividem o socket do proxy
const MAX_NAO_ENCONTRADOS_SOCKET = 200;
const MAX_CORPO_BYTES = 512 * 1024;
const IP_VALIDO = /^[0-9A-Fa-f:.]{2,45}$/;
// Cabeçalhos que a borda (Cloudflare na frente do Render) SOBRESCREVE com o
// IP de quem conectou — mesma convenção de shopeeJornadaController.ipDe.
const CABECALHOS_IP = ["true-client-ip", "cf-connecting-ip"];

const chamadas = new Map(); // ip → { quantidade, expira }
const naoEncontrados = new Map(); // ip → { quantidade, expira }

// Chave do limitador. X-Forwarded-For NUNCA é usado: o cliente escreve a
// parte da esquerda e o Render só acrescenta (ver shopeeJornadaController.js
// e shopeeAutorizacaoJornada.js). Sem cabeçalho confiável válido, cai no
// endereço do socket (o proxy: todos dividem o balde), com teto 10× maior —
// nesse caso o token de 64 hex continua sendo a proteção principal.
function chaveDe(req) {
  const h = (req && req.headers) || {};
  for (const nome of CABECALHOS_IP) {
    const v = typeof h[nome] === "string" ? h[nome].trim() : "";
    if (IP_VALIDO.test(v)) return { ip: v, confiavel: true };
  }
  const sock = String((req && req.socket && req.socket.remoteAddress) || (req && req.ip) || "desconhecido").slice(0, 64);
  return { ip: sock, confiavel: false };
}

function limparVencidos(mapa, agora) {
  for (const [ip, entrada] of mapa) {
    if (entrada.expira <= agora) mapa.delete(ip);
  }
}

function entradaDe(mapa, ip, agora) {
  const e = mapa.get(ip);
  return e && e.expira > agora ? e : { quantidade: 0, expira: agora + JANELA_MS };
}

function recusar(res, status, entrada, agora) {
  res.set("Retry-After", String(Math.max(1, Math.ceil((entrada.expira - agora) / 1000))));
  if (status === 503) {
    return res.status(503).json({ ok: false, codigo: "CAPACIDADE_LIMITADOR", motivo: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
  }
  return res.status(429).json({ ok: false, codigo: "LIMITE_TENTATIVAS", motivo: "Muitas tentativas. Tente novamente em alguns minutos." });
}

function limitarPedidosSeller(req, res, next) {
  const agora = Date.now();
  limparVencidos(chamadas, agora);
  limparVencidos(naoEncontrados, agora);
  const { ip: ipBruto, confiavel } = chaveDe(req);
  const ip = (confiavel ? "ip:" : "sock:") + ipBruto;
  const maxChamadas = confiavel ? MAX_CHAMADAS : MAX_CHAMADAS_SOCKET;
  const maxFalhas = confiavel ? MAX_NAO_ENCONTRADOS : MAX_NAO_ENCONTRADOS_SOCKET;

  const falhas = entradaDe(naoEncontrados, ip, agora);
  if (falhas.quantidade >= maxFalhas) return recusar(res, 429, falhas, agora);

  const entrada = entradaDe(chamadas, ip, agora);
  if (entrada.quantidade >= maxChamadas) return recusar(res, 429, entrada, agora);
  if (!chamadas.has(ip) && chamadas.size >= MAX_IPS) {
    const proxima = Math.min(...Array.from(chamadas.values(), (e) => e.expira));
    return recusar(res, 503, { expira: proxima }, agora);
  }
  entrada.quantidade += 1;
  chamadas.set(ip, entrada);

  // Conta os 404 (token inexistente/expirado) depois que a resposta sai.
  res.on("finish", () => {
    if (res.statusCode !== 404) return;
    const t = Date.now();
    const f = entradaDe(naoEncontrados, ip, t);
    if (!naoEncontrados.has(ip) && naoEncontrados.size >= MAX_IPS) return;
    f.quantidade += 1;
    naoEncontrados.set(ip, f);
  });
  return next();
}

// Parser próprio do caminho público: lê no máximo 512 KB (conta os bytes
// recebidos, não só o Content-Length declarado) e responde JSON uniforme.
const _jsonPublico = express.json({ limit: MAX_CORPO_BYTES });
function erroDoParser(err, req, res, next) {
  if (err && (err.type === "entity.too.large" || err.status === 413)) {
    return res.status(413).json({ ok: false, codigo: "CORPO_GRANDE", motivo: "Respostas grandes demais." });
  }
  if (err && (err.type === "entity.parse.failed" || err.status === 400)) {
    return res.status(400).json({ ok: false, codigo: "RESPOSTA_INVALIDA", motivo: "Respostas inválidas." });
  }
  return next(err);
}
const parserCorpo = [_jsonPublico, erroDoParser];

router.get("/public/pedidos-seller/:token", limitarPedidosSeller, ctrl.publicoLer);
router.post("/public/pedidos-seller/:token/responder", limitarPedidosSeller, ctrl.publicoResponder);

router.parserCorpo = parserCorpo;

// Só para testes.
router._limitador = {
  limpar() { chamadas.clear(); naoEncontrados.clear(); },
  chaveDe,
  MAX_CHAMADAS,
  MAX_CHAMADAS_SOCKET,
  MAX_NAO_ENCONTRADOS,
  MAX_CORPO_BYTES,
};

module.exports = router;
