// Autorização unificada Shopee (link único por Conta) — rotas admin, página
// pública do lojista e a etapa de callback das jornadas.
//
// Admin (authMiddleware + requireAdmin):
//   GET  /shopee/live/jornadas                 resumo X/N de todas as Contas Shopee
//   GET  /shopee/live/jornada?clienteContaId=  estado dos apps + jornada atual (sem link)
//   POST /shopee/live/jornada                  gera link (revoga o anterior); link só nesta resposta
//   POST /shopee/live/jornada/revogar          revoga a jornada ativa da Conta
// Público (sem login; rate limit + headers de segurança):
//   GET  /shopee/conectar                      página "Conecte sua loja Shopee" (token no #fragmento)
//   POST /shopee/conectar/estado    {token}    progresso
//   POST /shopee/conectar/continuar {token, confirmarLoja?}  URL oficial da próxima etapa
// Callback: o /shopee/callback existente chama callbackJornada quando o state
// não é do fluxo individual (memória). Conta, app e ambiente vêm SÓ do state
// persistido; nada da query/navegador escolhe isso.
const crypto = require("crypto");
const { readLiveConfig, LIVE_APPS } = require("../services/shopee/shopeeLiveConfig");
const { buildAuthorizationUrl, exchangeCodeForToken, ShopeeAuthError } = require("../services/shopee/shopeeTestAuth");
const shopeeGrantService = require("../services/shopee/shopeeGrantService");
const J = require("../services/shopee/shopeeAutorizacaoJornada");

const LOG = "[Shopee jornada]";

// ── Rate limit em memória (por instância), janela fixa ─────────────────────
function createRateLimiter({ janelaMs = 60 * 1000, max = 30, now = Date.now, maxChaves = 10000 } = {}) {
  const contagem = new Map();
  return function permitir(chave) {
    const agora = now();
    if (contagem.size > maxChaves) {
      for (const [k, v] of contagem) if (v.fim <= agora) contagem.delete(k);
      if (contagem.size > maxChaves) contagem.clear();
    }
    const atual = contagem.get(chave);
    if (!atual || atual.fim <= agora) {
      contagem.set(chave, { n: 1, fim: agora + janelaMs });
      return true;
    }
    atual.n += 1;
    return atual.n <= max;
  };
}

// IP do cliente para o rate limit por IP. Nunca X-Forwarded-For (o Render só
// acrescenta; o cliente forja a parte da esquerda). Lê o header configurado
// (padrão True-Client-IP, do Cloudflare na frente do Render); sem ele, o
// endereço do socket (o proxy: todos dividem o balde — por isso o limite por
// IP é folgado e o limite por TOKEN é a proteção principal).
// null = limite por IP desligado (SHOPEE_JORNADA_CLIENT_IP_HEADER=none).
function ipDe(req, headerIp) {
  if (!headerIp) return null;
  const bruto = req.headers && req.headers[headerIp];
  const v = typeof bruto === "string" ? bruto.trim() : "";
  const ip = /^[0-9A-Fa-f:.]{2,45}$/.test(v) ? v : "";
  return (ip || (req.socket && req.socket.remoteAddress) || req.ip || "?").slice(0, 64);
}

function lerShopId(valor) {
  if (typeof valor !== "string" || !/^[1-9]\d{0,15}$/.test(valor)) return null;
  const n = Number(valor);
  return Number.isSafeInteger(n) ? n : null;
}

function escapar(texto) {
  return String(texto == null ? "" : texto)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// ── Headers das respostas públicas ─────────────────────────────────────────
function headersPublicos(res, nonce) {
  res.set({
    "Content-Security-Policy": [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "connect-src 'self'",
      "img-src 'self' data:",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    Pragma: "no-cache",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "X-Robots-Tag": "noindex, nofollow",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#f4f5f7;color:#1c1f26}
main{max-width:520px;margin:0 auto;padding:24px 16px}
.card{background:#fff;border:1px solid #dfe2e8;border-radius:12px;padding:24px;box-shadow:0 4px 24px rgba(0,0,0,.06)}
h1{font-size:1.5rem;margin:0 0 4px}
.loja{color:#667085;margin:0 0 16px}
.barra{height:8px;border-radius:99px;background:#e6e8ee;overflow:hidden;margin:8px 0 4px}
.barra>span{display:block;height:100%;background:#ee4d2d}
.progresso{font-size:.9rem;color:#475467;margin:0 0 16px}
ul{list-style:none;padding:0;margin:0 0 20px}
li{display:flex;justify-content:space-between;gap:12px;align-items:center;padding:12px 0;border-bottom:1px solid #eef0f4}
li:last-child{border-bottom:0}
.app strong{display:block}
.app small{color:#667085}
.tag{font-size:.8rem;font-weight:600;padding:4px 10px;border-radius:99px;white-space:nowrap}
.ok{background:#e6f6ea;color:#17602b}.pend{background:#fff4d6;color:#7a5200}
.re{background:#fde8e8;color:#8a1c1c}.ind{background:#eef0f4;color:#475467}
.msg{padding:12px 14px;border-radius:8px;margin:0 0 16px}
.msg.ok{background:#e6f6ea;color:#17602b}.msg.err{background:#fde8e8;color:#8a1c1c}.msg.info{background:#eef4ff;color:#1c3f8a}
.btn{display:block;width:100%;text-align:center;padding:14px 16px;border:0;border-radius:8px;background:#ee4d2d;color:#fff;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
.btn[disabled]{opacity:.55;cursor:not-allowed}
.conf{display:flex;gap:10px;align-items:flex-start;margin:0 0 16px;font-size:.95rem}
.conf input{margin-top:4px;width:18px;height:18px}
.nota{font-size:.85rem;color:#667085;margin:16px 0 0}
`;

const ESTADO_TEXTO = {
  conectado: ["Conectado", "ok"],
  renovavel: ["Conectado", "ok"],
  pendente: ["Pendente", "pend"],
  reautorizar: ["Autorizar novamente", "re"],
  indisponivel: ["Em breve", "ind"],
};

function htmlLista(resumo) {
  return `<ul>${resumo.apps.map((a) => {
    const [txt, cls] = ESTADO_TEXTO[a.estado] || ["—", "ind"];
    return `<li><span class="app"><strong>${escapar(a.rotulo)}</strong><small>${escapar(a.descricao)}</small></span><span class="tag ${cls}">${escapar(txt)}</span></li>`;
  }).join("")}</ul>`;
}

function htmlProgresso(resumo) {
  // Largura da barra vem de uma regra CSS com nonce (CSP sem 'unsafe-inline').
  return `<div class="barra" aria-hidden="true"><span></span></div>`
    + `<p class="progresso">${resumo.conectados} de ${resumo.total} autorizações concluídas</p>`;
}

// Página do callback (servidor). `continuarUrl` só existe quando há uma etapa
// segura a seguir; a URL é a oficial da Shopee montada no servidor.
function renderPaginaEtapa({ nonce, titulo, mensagem, tipo = "info", loja, resumo, continuarUrl, continuarRotulo, autoAvancar }) {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
${continuarUrl && autoAvancar ? `<meta http-equiv="refresh" content="3;url=${escapar(continuarUrl)}">` : ""}
<title>Conecte sua loja Shopee</title>
<style nonce="${nonce}">${CSS}${resumo ? `.barra>span{width:${resumo.total ? Math.round((resumo.conectados / resumo.total) * 100) : 0}%}` : ""}</style>
</head>
<body>
<main><div class="card">
<h1>Conecte sua loja Shopee</h1>
${loja ? `<p class="loja">${escapar(loja)}</p>` : ""}
<div class="msg ${tipo === "ok" ? "ok" : tipo === "err" ? "err" : "info"}" role="status"><strong>${escapar(titulo)}</strong>${mensagem ? `<br>${escapar(mensagem)}` : ""}</div>
${resumo ? htmlProgresso(resumo) + htmlLista(resumo) : ""}
${continuarUrl ? `<a class="btn" href="${escapar(continuarUrl)}" rel="noreferrer">${escapar(continuarRotulo || "Continuar autorização")}</a>
${autoAvancar ? `<p class="nota">Você será levado à Shopee em instantes.</p>` : ""}
<p class="nota">Você será levado ao site oficial da Shopee. Este botão vale por 10 minutos; se expirar, abra de novo o link que você recebeu.</p>` : ""}
</div></main>
</body>
</html>`;
}

// Página pública (shell). O token fica no #fragmento: não vai em log de acesso
// nem em Referer. O JS só fala com esta mesma API.
function renderPaginaPublica(nonce) {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<title>Conecte sua loja Shopee</title>
<style nonce="${nonce}">${CSS}</style>
</head>
<body>
<main><div class="card" id="app" aria-live="polite">
<h1>Conecte sua loja Shopee</h1>
<p class="loja" id="loja">Carregando…</p>
<div id="conteudo"></div>
</div></main>
<script nonce="${nonce}">
(function () {
  "use strict";
  var m = /[#&]t=([A-Za-z0-9_-]{43})(?:&|$)/.exec(location.hash || "");
  var token = m ? m[1] : null;
  var base = location.pathname.replace(/\\/+$/, "");
  var $ = function (id) { return document.getElementById(id); };
  var ESTADOS = { conectado: ["Conectado", "ok"], renovavel: ["Conectado", "ok"], pendente: ["Pendente", "pend"], reautorizar: ["Autorizar novamente", "re"], indisponivel: ["Em breve", "ind"] };
  function el(tag, txt, cls) { var e = document.createElement(tag); if (txt != null) e.textContent = String(txt); if (cls) e.className = cls; return e; }
  function aviso(txt, tipo) { var d = el("div", txt, "msg " + (tipo || "info")); d.setAttribute("role", "status"); return d; }
  function post(rota, corpo) {
    return fetch(base + "/" + rota, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo), credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" })
      .then(function (r) { return r.json().catch(function () { return { ok: false, erro: "Não foi possível falar com o servidor. Tente novamente em instantes." }; }); })
      .catch(function () { return { ok: false, erro: "Sem conexão. Verifique sua internet e tente novamente." }; });
  }
  function render(d) {
    var c = $("conteudo"); c.textContent = "";
    $("loja").textContent = d.loja ? d.loja : "";
    if (!d.ok) { c.appendChild(aviso(d.erro || "Não foi possível abrir este link.", "err")); return; }
    var pct = d.total ? Math.round(d.conectados / d.total * 100) : 0;
    var barra = el("div", null, "barra"); var sp = el("span"); sp.style.width = pct + "%"; barra.appendChild(sp); c.appendChild(barra);
    c.appendChild(el("p", d.conectados + " de " + d.total + " autorizações concluídas", "progresso"));
    var ul = el("ul");
    d.apps.forEach(function (a) {
      var li = el("li"); var s = el("span", null, "app"); s.appendChild(el("strong", a.rotulo)); s.appendChild(el("small", a.descricao)); li.appendChild(s);
      var e = ESTADOS[a.estado] || ["—", "ind"]; li.appendChild(el("span", e[0], "tag " + e[1])); ul.appendChild(li);
    });
    c.appendChild(ul);
    if (d.completo) { c.appendChild(aviso("Tudo certo! Sua loja Shopee está conectada à VenForce. Você já pode fechar esta página.", "ok")); return; }
    if (!d.proximo) {
      c.appendChild(aviso(d.conectados > 0
        ? "Você concluiu as autorizações disponíveis agora. A VenForce avisará quando a próxima etapa estiver liberada."
        : "Nenhuma autorização está disponível no momento. Fale com a VenForce.", "info"));
      return;
    }
    c.appendChild(el("p", "Próxima etapa: " + d.proximo.rotulo + ". Você será levado ao site oficial da Shopee para autorizar.", "progresso"));
    var conf = null;
    if (d.exigeConfirmacaoLoja) {
      var lab = el("label", null, "conf"); conf = document.createElement("input"); conf.type = "checkbox";
      lab.appendChild(conf); lab.appendChild(el("span", "Confirmo que vou entrar na Shopee com a loja " + (d.loja || "desta integração") + "."));
      c.appendChild(lab);
    }
    var b = el("button", "Continuar autorização", "btn"); b.type = "button";
    if (conf) { b.disabled = true; conf.addEventListener("change", function () { b.disabled = !conf.checked; }); }
    b.addEventListener("click", function () {
      b.disabled = true; b.textContent = "Abrindo a Shopee…";
      post("continuar", { token: token, confirmarLoja: conf ? conf.checked === true : false }).then(function (r) {
        if (r && r.ok && typeof r.url === "string" && r.url.indexOf("https://") === 0) { location.assign(r.url); return; }
        b.disabled = false; b.textContent = "Continuar autorização";
        c.appendChild(aviso((r && r.erro) || "Não foi possível continuar.", "err"));
      });
    });
    c.appendChild(b);
    c.appendChild(el("p", "As etapas já concluídas ficam salvas. Se precisar parar, é só abrir este link de novo depois.", "nota"));
  }
  if (!token) { render({ ok: false, erro: "Link incompleto. Abra o link exatamente como você recebeu." }); return; }
  post("estado", { token: token }).then(render);
})();
</script>
</body>
</html>`;
}

function createShopeeJornadaController({
  repo = J.createJornadaRepository(),
  grants = shopeeGrantService,
  readLive = readLiveConfig,
  exchange = exchangeCodeForToken,
  buildAuthUrl = buildAuthorizationUrl,
  env = process.env,
  logger = console,
  now = Date.now,
  limiteIp = createRateLimiter({ janelaMs: 60 * 1000, max: 120 }),
  limiteToken = createRateLimiter({ janelaMs: 60 * 1000, max: 20 }),
} = {}) {
  const configurado = (app) => Boolean(readLive(app).configured);
  const habilitada = () => J.jornadaHabilitada(env);
  const permitirIp = (req) => {
    const ip = ipDe(req, J.lerHeaderIp(env));
    return ip === null ? true : limiteIp(`ip:${ip}`);
  };
  const DESLIGADA_PUBLICO = "A conexão com a Shopee está temporariamente indisponível. Tente novamente mais tarde; as etapas já concluídas continuam salvas.";

  async function resumoDaConta(clienteContaId, apps = LIVE_APPS) {
    const lista = await grants.statusGrantsLive({ clienteContaId });
    return J.resumirApps({ apps, grants: lista, configurado, now: now() });
  }

  function nomeLoja(conta) {
    if (!conta) return null;
    return conta.conta_nome || conta.cliente_nome || null;
  }

  function contaUtilizavel(conta) {
    return Boolean(conta && conta.marketplace === "shopee" && conta.ativo !== false && conta.cliente_ativo !== false);
  }

  function erroJson(res, err, contexto) {
    if (err instanceof J.JornadaError || err instanceof shopeeGrantService.ShopeeGrantError) {
      return res.status(err.status).json({ ok: false, code: err.code, erro: err.message });
    }
    logger.error(`${LOG} ${contexto}: ${(err && err.code) || "ERRO_INTERNO"}`);
    return res.status(500).json({ ok: false, erro: "Erro interno." });
  }

  function jornadaAdmin(j) {
    if (!j) return null;
    return {
      id: j.id,
      situacao: J.situacao(j),
      apps: j.apps,
      shopIdEsperado: j.shopIdEsperado,
      criadoPor: j.criadoPor,
      criadoEm: j.criadoEm,
      expiraEm: j.expiraEm,
      ultimoAcessoEm: j.ultimoAcessoEm,
      lojaConfirmadaEm: j.lojaConfirmadaEm,
      concluidoEm: j.concluidoEm,
      revogadoEm: j.revogadoEm,
      motivoRevogacao: j.motivoRevogacao,
    };
  }

  // ── Admin ────────────────────────────────────────────────────────────────
  async function resumoAdminController(req, res) {
    try {
      const [contas, todos, ativas] = await Promise.all([
        grants.listarContasShopee({ app: "marketing" }),
        grants.statusGrantsLive({}),
        repo.listarAtivas(),
      ]);
      const porConta = new Map();
      for (const g of todos) {
        if (!porConta.has(g.clienteContaId)) porConta.set(g.clienteContaId, []);
        porConta.get(g.clienteContaId).push(g);
      }
      const jornadaPorConta = new Map(ativas.map((j) => [j.clienteContaId, j]));
      const out = {};
      for (const c of contas) {
        const r = J.resumirApps({ apps: LIVE_APPS, grants: porConta.get(c.clienteContaId) || [], configurado, now: now() });
        const j = jornadaPorConta.get(c.clienteContaId) || null;
        out[c.clienteContaId] = {
          conectados: r.conectados,
          total: r.total,
          completo: r.completo,
          estados: Object.fromEntries(r.apps.map((a) => [a.app, a.estado])),
          jornada: j ? { id: j.id, situacao: J.situacao(j), expiraEm: j.expiraEm } : null,
        };
      }
      return res.json({ ok: true, ambiente: "live", habilitada: habilitada(), apps: LIVE_APPS.map((a) => ({ app: a, rotulo: J.ROTULOS[a], configurado: configurado(a) })), contas: out });
    } catch (err) {
      return erroJson(res, err, "resumo das jornadas");
    }
  }

  async function statusAdminController(req, res) {
    const contaId = J.contaIdValido(req.query && req.query.clienteContaId);
    if (!contaId) return res.status(400).json({ ok: false, code: "CONTA_INVALIDA", erro: "clienteContaId inválido." });
    try {
      const conta = await repo.buscarConta(contaId);
      if (!conta || conta.marketplace !== "shopee") {
        return res.status(404).json({ ok: false, code: "CONTA_NAO_ENCONTRADA", erro: "Conta Shopee não encontrada." });
      }
      const [resumo, ultima] = await Promise.all([resumoDaConta(contaId), repo.buscarUltimaDaConta(contaId)]);
      return res.json({
        ok: true,
        ambiente: "live",
        habilitada: habilitada(),
        clienteContaId: contaId,
        conta: {
          cliente: conta.cliente_nome || null,
          conta: conta.conta_nome || null,
          lojaVinculada: conta.external_account_id ? String(conta.external_account_id) : null,
          podeGerarLink: contaUtilizavel(conta),
        },
        ...resumo,
        jornada: jornadaAdmin(ultima),
      });
    } catch (err) {
      return erroJson(res, err, "status da jornada");
    }
  }

  async function gerarAdminController(req, res) {
    const body = req.body || {};
    if (!habilitada()) {
      return res.status(503).json({ ok: false, code: "JORNADA_DESLIGADA", erro: "Autorização unificada desligada (SHOPEE_JORNADA_ENABLED). Use os links individuais." });
    }
    const cfg = J.lerConfigJornada(env);
    if (!cfg.linkBase) {
      return res.status(503).json({ ok: false, code: "LINK_BASE_AUSENTE", erro: "Defina SHOPEE_LIVE_REDIRECT_URL ou SHOPEE_JORNADA_LINK_BASE (https)." });
    }
    let ttlHoras = cfg.ttlHoras;
    if (body.validadeHoras !== undefined && body.validadeHoras !== null && body.validadeHoras !== "") {
      ttlHoras = Number(body.validadeHoras);
      if (!Number.isInteger(ttlHoras) || ttlHoras < J.TTL_MIN_HORAS || ttlHoras > J.TTL_MAX_HORAS) {
        return res.status(400).json({ ok: false, code: "VALIDADE_INVALIDA", erro: J.ERROS.VALIDADE_INVALIDA[1] });
      }
    }
    let apps = LIVE_APPS.slice();
    if (body.apps !== undefined) {
      if (!Array.isArray(body.apps) || !body.apps.length) return res.status(400).json({ ok: false, code: "APP_INVALIDO", erro: "apps inválido." });
      const pedidos = [...new Set(body.apps.map((a) => String(a).trim().toLowerCase()))];
      if (pedidos.some((a) => !LIVE_APPS.includes(a))) return res.status(400).json({ ok: false, code: "APP_INVALIDO", erro: "App Shopee desconhecido." });
      apps = pedidos;
    }
    const shopIdInformado = J.shopIdValido(body.shopIdEsperado);
    if (shopIdInformado === undefined) return res.status(400).json({ ok: false, code: "SHOP_ID_INVALIDO", erro: J.ERROS.SHOP_ID_INVALIDO[1] });

    let conta;
    try {
      conta = await grants.validarContaShopee(body.clienteContaId);
    } catch (err) {
      return erroJson(res, err, "validar Conta da jornada");
    }
    const contaId = Number(conta.id);
    const vinculada = conta.external_account_id ? String(conta.external_account_id) : null;
    if (vinculada && shopIdInformado && String(shopIdInformado) !== vinculada) {
      return res.status(409).json({ ok: false, code: "SHOPEE_ACCOUNT_MISMATCH", erro: "O shop_id informado é diferente da loja já vinculada a esta Conta." });
    }
    try {
      if (!vinculada && shopIdInformado && await repo.lojaEmOutraConta(shopIdInformado, contaId)) {
        return res.status(409).json({ ok: false, code: "SHOP_EM_OUTRA_CONTA", erro: "Esta loja Shopee já está vinculada a outra Conta." });
      }
      const resumo = await resumoDaConta(contaId, apps);
      if (resumo.completo) {
        return res.status(409).json({ ok: false, code: "JA_INTEGRADA", erro: "Todos os apps pedidos já estão conectados nesta Conta.", ...resumo });
      }
      const userId = req.user ? req.user.id : null;
      const { token, jornada, revogadas } = await repo.criar({
        clienteContaId: contaId,
        apps,
        shopIdEsperado: vinculada ? Number(vinculada) : shopIdInformado || null,
        criadoPor: userId,
        ttlHoras,
      });
      logger.log(`${LOG} link gerado: jornada=${jornada.id} conta=${contaId} apps=${apps.join(",")} validade=${ttlHoras}h user=${userId ?? "?"}`
        + (revogadas.length ? ` substituiu=${revogadas.join(",")}` : ""));
      return res.json({
        ok: true,
        ambiente: "live",
        clienteContaId: contaId,
        link: `${cfg.linkBase}#t=${token}`,
        validadeHoras: ttlHoras,
        aviso: "Copie o link agora: ele não é salvo e não pode ser exibido de novo. Gerar outro link cancela este.",
        jornada: jornadaAdmin(jornada),
        revogouAnteriores: revogadas.length,
        ...resumo,
      });
    } catch (err) {
      return erroJson(res, err, "gerar jornada");
    }
  }

  async function revogarAdminController(req, res) {
    const contaId = J.contaIdValido(req.body && req.body.clienteContaId);
    if (!contaId) return res.status(400).json({ ok: false, code: "CONTA_INVALIDA", erro: "clienteContaId inválido." });
    try {
      const ids = await repo.revogar({ clienteContaId: contaId, revogadoPor: req.user ? req.user.id : null });
      logger.log(`${LOG} revogação: conta=${contaId} jornadas=${ids.join(",") || "nenhuma"} user=${req.user ? req.user.id : "?"}`);
      return res.json({ ok: true, clienteContaId: contaId, revogadas: ids.length });
    } catch (err) {
      return erroJson(res, err, "revogar jornada");
    }
  }

  // ── Público ──────────────────────────────────────────────────────────────
  function paginaPublicaController(req, res) {
    const nonce = crypto.randomBytes(16).toString("base64");
    headersPublicos(res, nonce);
    if (!permitirIp(req)) return res.status(429).type("text/plain").send("Muitas tentativas. Aguarde um minuto.");
    return res.status(200).type("html").send(renderPaginaPublica(nonce));
  }

  // Valida token + limites e devolve { jornada, conta } ou responde o erro.
  async function abrirJornadaPublica(req, res) {
    headersPublicos(res, crypto.randomBytes(16).toString("base64"));
    const token = req.body && req.body.token;
    if (!habilitada()) {
      res.status(503).json({ ok: false, code: "JORNADA_DESLIGADA", erro: DESLIGADA_PUBLICO });
      return null;
    }
    if (!permitirIp(req)) {
      res.status(429).json({ ok: false, erro: "Muitas tentativas. Aguarde um minuto e tente de novo." });
      return null;
    }
    if (!J.segredoValido(token)) {
      res.status(404).json({ ok: false, code: "LINK_INVALIDO", erro: J.ERROS.LINK_INVALIDO[1] });
      return null;
    }
    if (!limiteToken(`t:${J.hashSegredo(token)}`)) {
      res.status(429).json({ ok: false, erro: "Muitas tentativas. Aguarde um minuto e tente de novo." });
      return null;
    }
    const jornada = await repo.buscarPorToken(token, { registrarAcesso: true });
    if (!jornada) {
      res.status(404).json({ ok: false, code: "LINK_INVALIDO", erro: J.ERROS.LINK_INVALIDO[1] });
      return null;
    }
    const sit = J.situacao(jornada);
    if (sit === "revogada" || sit === "expirada") {
      const code = sit === "revogada" ? "LINK_REVOGADO" : "LINK_EXPIRADO";
      res.status(410).json({ ok: false, code, erro: J.ERROS[code][1] });
      return null;
    }
    // Conta revalidada a cada uso: inativa/de outro marketplace não segue.
    const conta = await repo.buscarConta(jornada.clienteContaId);
    if (!contaUtilizavel(conta)) {
      res.status(409).json({ ok: false, code: "CONTA_INDISPONIVEL", erro: "Esta integração não está disponível no momento. Fale com a VenForce." });
      return null;
    }
    return { jornada, conta, situacao: sit };
  }

  function exigeConfirmacaoLoja(jornada, conta) {
    return !conta.external_account_id && !jornada.shopIdEsperado && !jornada.lojaConfirmadaEm;
  }

  function respostaPublica(jornada, conta, resumo) {
    const proximo = resumo.proximoApp ? resumo.apps.find((a) => a.app === resumo.proximoApp) : null;
    return {
      ok: true,
      loja: nomeLoja(conta),
      apps: resumo.apps.map((a) => ({ rotulo: a.rotulo, descricao: a.descricao, estado: a.estado })),
      conectados: resumo.conectados,
      total: resumo.total,
      completo: resumo.completo,
      proximo: proximo && J.situacao(jornada) === "ativa" ? { rotulo: proximo.rotulo } : null,
      exigeConfirmacaoLoja: exigeConfirmacaoLoja(jornada, conta),
      expiraEm: jornada.expiraEm,
    };
  }

  async function estadoPublicoController(req, res) {
    try {
      const aberta = await abrirJornadaPublica(req, res);
      if (!aberta) return undefined;
      const { jornada, conta } = aberta;
      const resumo = await resumoDaConta(jornada.clienteContaId, jornada.apps);
      if (resumo.completo && J.situacao(jornada) === "ativa") {
        await repo.marcarConcluida(jornada.id);
        jornada.status = "concluida";
      }
      return res.json(respostaPublica(jornada, conta, resumo));
    } catch (err) {
      logger.error(`${LOG} estado público: ${(err && err.code) || "ERRO_INTERNO"}`);
      return res.status(500).json({ ok: false, erro: "Não foi possível carregar agora. Tente novamente em instantes." });
    }
  }

  async function continuarPublicoController(req, res) {
    try {
      const aberta = await abrirJornadaPublica(req, res);
      if (!aberta) return undefined;
      const { jornada, conta, situacao: sit } = aberta;
      if (sit === "concluida") return res.status(409).json({ ok: false, code: "LINK_CONCLUIDO", erro: J.ERROS.LINK_CONCLUIDO[1] });
      const resumo = await resumoDaConta(jornada.clienteContaId, jornada.apps);
      if (resumo.completo) {
        await repo.marcarConcluida(jornada.id);
        return res.status(409).json({ ok: false, code: "LINK_CONCLUIDO", erro: "Tudo certo: todas as autorizações já estão concluídas." });
      }
      if (!resumo.proximoApp) {
        return res.status(409).json({ ok: false, code: "SEM_ETAPA_DISPONIVEL", erro: "Não há autorização disponível agora. A VenForce avisará quando a próxima etapa estiver liberada." });
      }
      if (exigeConfirmacaoLoja(jornada, conta)) {
        if (req.body.confirmarLoja !== true) {
          return res.status(409).json({ ok: false, code: "CONFIRMACAO_LOJA", erro: "Confirme a loja antes de continuar." });
        }
        await repo.confirmarLoja(jornada.id);
      }
      const r = await emitirEtapa(jornada, resumo.proximoApp);
      if (!r.ok) return res.status(r.status).json({ ok: false, code: r.code, erro: r.erro });
      return res.json({ ok: true, url: r.url, etapa: J.ROTULOS[resumo.proximoApp], stateExpiraEm: r.expiraEm });
    } catch (err) {
      if (err instanceof J.JornadaError) return res.status(err.status).json({ ok: false, code: err.code, erro: err.message });
      logger.error(`${LOG} continuar: ${(err && err.code) || "ERRO_INTERNO"}`);
      return res.status(500).json({ ok: false, erro: "Não foi possível continuar agora. Tente novamente em instantes." });
    }
  }

  // Emite o state persistido da etapa e monta a URL oficial (mesmo builder do
  // fluxo individual). Falhou a URL ⇒ o state é invalidado na hora.
  async function emitirEtapa(jornada, app) {
    const config = readLive(app);
    if (!config.configured || config.ambiente !== "live") {
      return { ok: false, status: 503, code: "APP_INDISPONIVEL", erro: "Esta etapa ainda não está disponível." };
    }
    const emitido = await repo.emitirState({ jornadaId: jornada.id, app });
    try {
      const url = buildAuthUrl(config, emitido.state);
      logger.log(`${LOG} etapa emitida: jornada=${jornada.id} conta=${jornada.clienteContaId} app=${app}`);
      return { ok: true, url, expiraEm: emitido.expiraEm };
    } catch (err) {
      await repo.invalidarState(emitido.stateId, "URL_FALHOU");
      logger.error(`${LOG} falha ao montar URL: jornada=${jornada.id} app=${app} code=${(err && err.code) || "ERRO_INTERNO"}`);
      return { ok: false, status: 500, code: "URL_FALHOU", erro: "Não foi possível abrir a Shopee agora. Tente novamente." };
    }
  }

  // ── Callback (etapa da jornada) ──────────────────────────────────────────
  // Retorna false quando o state não é de jornada (o controller segue com a
  // resposta padrão). Qualquer outro caso já respondeu.
  async function callbackJornada(req, res, { state, code, shopIdRaw, mainAccountId }) {
    let consumo;
    try {
      consumo = await repo.consumirState(state);
    } catch (err) {
      logger.error(`${LOG} callback: falha ao ler state (${(err && err.code) || "ERRO_INTERNO"})`);
      const nonce = crypto.randomBytes(16).toString("base64");
      headersPublicos(res, nonce);
      res.status(503).send(renderPaginaEtapa({ nonce, tipo: "err", titulo: "Não foi possível confirmar agora", mensagem: "Abra de novo o link que você recebeu em alguns instantes." }));
      return true;
    }
    if (consumo === null) return false;

    const nonce = crypto.randomBytes(16).toString("base64");
    headersPublicos(res, nonce);
    const etapa = consumo.etapa || {};
    if (!habilitada()) {
      // Desligamento de emergência: o state já foi consumido; nada é trocado/salvo.
      if (etapa.stateId) { try { await repo.registrarResultado(etapa.stateId, "JORNADA_DESLIGADA"); } catch (_) { /* auditoria */ } }
      logger.warn(`${LOG} callback recusado: autorização unificada desligada (jornada=${etapa.jornadaId ?? "?"})`);
      res.status(503).send(renderPaginaEtapa({ nonce, tipo: "err", titulo: "Autorização temporariamente indisponível", mensagem: `Nada foi salvo nesta etapa. ${DESLIGADA_PUBLICO}` }));
      return true;
    }
    const rotulo = J.ROTULOS[etapa.app] || "Shopee";

    // Página com o progresso atual e, se seguro, o botão da próxima etapa.
    async function pagina(status, { titulo, mensagem, tipo, jornada, conta, continuar = true }) {
      let resumo = null;
      let continuarUrl = null;
      let continuarRotulo = null;
      let msg = mensagem;
      let tit = titulo;
      let tp = tipo;
      try {
        if (jornada && conta) {
          resumo = await resumoDaConta(jornada.clienteContaId, jornada.apps);
          if (resumo.completo) {
            if (J.situacao(jornada) === "ativa") await repo.marcarConcluida(jornada.id);
            if (tp !== "err") {
              tit = "Tudo certo! Sua loja Shopee está conectada.";
              msg = "Todas as autorizações foram concluídas. Você já pode fechar esta página.";
              tp = "ok";
            }
          } else if (continuar && resumo.proximoApp && J.situacao(jornada) === "ativa" && !exigeConfirmacaoLoja(jornada, conta)) {
            const r = await emitirEtapa(jornada, resumo.proximoApp);
            if (r.ok) {
              continuarUrl = r.url;
              continuarRotulo = `Continuar: autorizar ${J.ROTULOS[resumo.proximoApp]}`;
            }
          } else if (!resumo.proximoApp && resumo.indisponiveis.length && tp !== "err") {
            msg = `${msg ? `${msg} ` : ""}As demais autorizações ainda não estão disponíveis; a VenForce avisará quando forem liberadas.`;
          }
        }
      } catch (err) {
        logger.error(`${LOG} callback: falha ao montar progresso (${(err && err.code) || "ERRO_INTERNO"})`);
      }
      const autoAvancar = J.lerConfigJornada(env).autoAvancar && tp === "ok" && Boolean(continuarUrl);
      if (!continuarUrl && resumo && !resumo.completo && (tp === "err" || !continuar)) {
        msg = `${msg ? `${msg} ` : ""}As etapas já concluídas continuam salvas. Para tentar de novo, abra o link que você recebeu.`;
      }
      res.status(status).send(renderPaginaEtapa({
        nonce, titulo: tit, mensagem: msg, tipo: tp, loja: nomeLoja(conta), resumo, continuarUrl, continuarRotulo, autoAvancar,
      }));
      return true;
    }

    const fim = async (resultado) => {
      if (etapa.stateId) {
        try { await repo.registrarResultado(etapa.stateId, resultado); } catch (_) { /* só auditoria */ }
      }
    };

    try {
      if (!consumo.ok) {
        logger.warn(`${LOG} callback recusado: state ${consumo.motivo} jornada=${etapa.jornadaId ?? "?"}`);
        const jornada = etapa.jornadaId ? await repo.buscarPorId(etapa.jornadaId) : null;
        const conta = jornada ? await repo.buscarConta(jornada.clienteContaId) : null;
        return pagina(400, {
          tipo: "err",
          titulo: consumo.motivo === "EXPIRADO" ? "Esta etapa expirou" : "Esta etapa já foi processada",
          mensagem: consumo.motivo === "EXPIRADO"
            ? "Passaram mais de 10 minutos desde que você abriu a Shopee. Nada foi salvo nesta etapa."
            : "Nada foi alterado.",
          jornada: jornada && J.situacao(jornada) === "ativa" ? jornada : null,
          conta: contaUtilizavel(conta) ? conta : null,
          // Recarregar/repetir um callback velho NÃO emite etapa nova: isso
          // invalidaria o state que o lojista pode estar usando em outra aba.
          continuar: false,
        });
      }

      const jornada = await repo.buscarPorId(etapa.jornadaId);
      const sit = J.situacao(jornada);
      if (!jornada || etapa.ambiente !== "live" || jornada.ambiente !== "live"
        || jornada.clienteContaId !== etapa.clienteContaId || !jornada.apps.includes(etapa.app)) {
        await fim("INTEGRIDADE");
        logger.error(`${LOG} callback: etapa sem vínculo íntegro com a jornada (jornada=${etapa.jornadaId})`);
        return pagina(400, { tipo: "err", titulo: "Autorização não concluída", mensagem: "Este link não é válido. Peça um novo link à VenForce." });
      }
      if (sit !== "ativa") {
        await fim(`JORNADA_${sit.toUpperCase()}`);
        const textos = {
          revogada: "Este link foi cancelado pela VenForce. Nada foi salvo nesta etapa. Peça um novo link.",
          expirada: "Este link expirou. Nada foi salvo nesta etapa. Peça um novo link à VenForce.",
          concluida: "Esta loja já concluiu as autorizações deste link. Nada foi alterado.",
        };
        return pagina(sit === "concluida" ? 200 : 410, { tipo: sit === "concluida" ? "info" : "err", titulo: "Autorização não aplicada", mensagem: textos[sit] });
      }

      const conta = await repo.buscarConta(jornada.clienteContaId);
      if (!contaUtilizavel(conta)) {
        await fim("CONTA_INDISPONIVEL");
        return pagina(409, { tipo: "err", titulo: "Autorização não concluída", mensagem: "Esta integração não está disponível no momento. Fale com a VenForce." });
      }

      if (typeof code !== "string" || code.trim() === "") {
        await fim("SEM_CODE");
        logger.warn(`${LOG} callback sem code (cancelado?): jornada=${jornada.id} app=${etapa.app}`);
        return pagina(200, {
          tipo: "err",
          titulo: `A autorização de ${rotulo} não foi concluída`,
          mensagem: "Parece que ela foi cancelada. As etapas já concluídas continuam salvas.",
          jornada, conta,
        });
      }

      const shopId = lerShopId(shopIdRaw);
      if (!shopId) {
        await fim(mainAccountId !== undefined ? "MAIN_ACCOUNT" : "SEM_SHOP_ID");
        return pagina(400, {
          tipo: "err",
          titulo: `A autorização de ${rotulo} não foi concluída`,
          mensagem: mainAccountId !== undefined
            ? "Autorize entrando com a loja (não com a conta principal)."
            : "A Shopee não informou a loja autorizada.",
          jornada, conta,
        });
      }

      const config = readLive(etapa.app);
      if (!config.configured || config.ambiente !== "live") {
        await fim("APP_INDISPONIVEL");
        logger.error(`${LOG} callback: app ${etapa.app} sem config LIVE`);
        return pagina(503, { tipo: "err", titulo: `A etapa ${rotulo} não está disponível agora`, mensagem: "Nada foi salvo nesta etapa.", jornada, conta, continuar: false });
      }

      // Grant válido nunca é sobrescrito: nem troca o code.
      const lista = await grants.statusGrantsLive({ clienteContaId: jornada.clienteContaId });
      const atual = J.classificarApp({ configurado: true, grant: lista.find((g) => g.app === etapa.app) || null, now: now() });
      if (J.estaConectado(atual.estado)) {
        await fim("JA_CONECTADO");
        return pagina(200, { tipo: "ok", titulo: `${rotulo} já estava conectado`, mensagem: "Nada foi alterado.", jornada, conta });
      }

      // Identidade da loja ANTES de trocar o code.
      const esperado = jornada.shopIdEsperado || (conta.external_account_id ? String(conta.external_account_id) : null);
      if (esperado && String(shopId) !== String(esperado)) {
        await fim("LOJA_DIVERGENTE");
        logger.warn(`${LOG} callback: loja divergente jornada=${jornada.id} conta=${jornada.clienteContaId} app=${etapa.app}`);
        return pagina(409, {
          tipo: "err",
          titulo: "A loja autorizada não é a desta integração",
          mensagem: "Nada foi salvo. Entre na Shopee com a loja correta e tente de novo.",
          jornada, conta,
        });
      }
      if (!esperado && !jornada.lojaConfirmadaEm) {
        await fim("LOJA_NAO_CONFIRMADA");
        return pagina(409, { tipo: "err", titulo: "Confirme a loja antes de autorizar", mensagem: "Nada foi salvo.", jornada, conta });
      }
      if (await repo.lojaEmOutraConta(shopId, jornada.clienteContaId)) {
        await fim("LOJA_EM_OUTRA_CONTA");
        logger.warn(`${LOG} callback: loja já vinculada a outra Conta (jornada=${jornada.id})`);
        return pagina(409, {
          tipo: "err",
          titulo: "Esta loja já está ligada a outro cadastro",
          mensagem: "Nada foi salvo. Fale com a VenForce.",
          jornada, conta, continuar: false,
        });
      }

      let token;
      try {
        token = await exchange(config, { code, shopId });
      } catch (err) {
        const c = err instanceof ShopeeAuthError ? err.code.replace(/^SHOPEE_TEST_/, "SHOPEE_") : "ERRO_INTERNO";
        await fim(`TROCA_FALHOU:${c}`);
        logger.error(`${LOG} token/get falhou: jornada=${jornada.id} app=${etapa.app} code=${c}`
          + (err instanceof ShopeeAuthError ? ` shopee_error=${err.shopeeError} request_id=${err.shopeeRequestId} diagnostico=${err.diagnostico}` : ""));
        return pagina(502, { tipo: "err", titulo: `A Shopee não confirmou a autorização de ${rotulo}`, mensagem: "Nada foi salvo nesta etapa. Tente novamente.", jornada, conta });
      }

      let salvo;
      try {
        salvo = await grants.salvarGrantLive({
          clienteContaId: jornada.clienteContaId,
          app: etapa.app,
          shopId,
          accessToken: token.accessToken,
          refreshToken: token.refreshToken,
          expireIn: token.expireIn,
          userId: jornada.criadoPor,
          shopeeRequestId: token.shopeeRequestId,
          chaveCifra: config.chaveCifra,
          // Dentro da transação (lock da loja + FOR UPDATE): se outro fluxo
          // gravou um grant VÁLIDO deste app entre a checagem e aqui, recusa.
          somenteSeGrantInvalido: true,
        });
      } catch (err) {
        const c = err instanceof shopeeGrantService.ShopeeGrantError ? err.code : "GRANT_NAO_PERSISTIDO";
        if (c === "GRANT_JA_VALIDO") {
          await fim("JA_CONECTADO_CONCORRENTE");
          logger.warn(`${LOG} grant válido gravado por outro fluxo durante a etapa: jornada=${jornada.id} app=${etapa.app} (mantido)`);
          return pagina(200, { tipo: "ok", titulo: `${rotulo} já estava conectado`, mensagem: "Nada foi alterado.", jornada, conta });
        }
        await fim(`GRANT_FALHOU:${c}`);
        logger.error(`${LOG} grant NÃO salvo: jornada=${jornada.id} conta=${jornada.clienteContaId} app=${etapa.app} code=${c}`);
        const divergente = c === "SHOPEE_ACCOUNT_MISMATCH" || c === "SHOP_EM_OUTRA_CONTA";
        return pagina(divergente ? 409 : 500, {
          tipo: "err",
          titulo: `A autorização de ${rotulo} não pôde ser salva`,
          mensagem: divergente ? "Esta loja não corresponde a esta integração. Nada foi salvo." : "Nada foi salvo nesta etapa. Tente novamente.",
          jornada, conta, continuar: !divergente,
        });
      }

      await repo.fixarLoja(jornada.id, shopId);
      jornada.shopIdEsperado = jornada.shopIdEsperado || String(shopId);
      await fim("GRANT_SALVO");
      logger.log(`${LOG} grant salvo: jornada=${jornada.id} conta=${salvo.clienteContaId} app=${etapa.app} grant=${salvo.grantId} reautorizacao=${salvo.reautorizacao}`);
      return pagina(200, { tipo: "ok", titulo: `${rotulo} conectado com sucesso`, mensagem: "", jornada, conta });
    } catch (err) {
      await fim("ERRO_INTERNO");
      logger.error(`${LOG} callback: erro inesperado (${(err && err.code) || "ERRO_INTERNO"})`);
      res.status(500).send(renderPaginaEtapa({ nonce, tipo: "err", titulo: "Não foi possível concluir agora", mensagem: "Abra de novo o link que você recebeu em alguns instantes." }));
      return true;
    }
  }

  return {
    resumoAdminController,
    statusAdminController,
    gerarAdminController,
    revogarAdminController,
    paginaPublicaController,
    estadoPublicoController,
    continuarPublicoController,
    callbackJornada,
  };
}

let padrao = null;
function controllerPadrao() {
  if (!padrao) padrao = createShopeeJornadaController();
  return padrao;
}

// Wrappers preguiçosos: o repositório só nasce quando a rota é usada.
const rota = (nome) => (req, res, next) => controllerPadrao()[nome](req, res, next);

module.exports = {
  createShopeeJornadaController,
  createRateLimiter,
  renderPaginaPublica,
  renderPaginaEtapa,
  controllerPadrao,
  resumoAdminController: rota("resumoAdminController"),
  statusAdminController: rota("statusAdminController"),
  gerarAdminController: rota("gerarAdminController"),
  revogarAdminController: rota("revogarAdminController"),
  paginaPublicaController: rota("paginaPublicaController"),
  estadoPublicoController: rota("estadoPublicoController"),
  continuarPublicoController: rota("continuarPublicoController"),
  callbackJornada: (req, res, ctx) => controllerPadrao().callbackJornada(req, res, ctx),
};
