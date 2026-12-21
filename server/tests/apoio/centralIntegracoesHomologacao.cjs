// Homologação LOCAL da Central de Integrações: http://127.0.0.1:4620
//
//   CENTRAL_INTEGRACOES_HOMOLOG_DATABASE_URL=postgres://vf@127.0.0.1:PORTA/vf_central_integracoes_homolog_1 \
//   node server/tests/apoio/centralIntegracoesHomologacao.cjs
//
// Real: autenticação, rotas, serviço, SQL, jornada Shopee e o build publicado em
// Portal/. Sintético: o banco (recriado a cada início) e o marketplace. Só escuta
// em 127.0.0.1, não inicia worker nem cron, e a CSP impede qualquer conexão do
// navegador para fora. Fica em tests/: não faz parte do servidor nem do bundle.
const url = process.env.CENTRAL_INTEGRACOES_HOMOLOG_DATABASE_URL;
if (!url) { console.error("Defina CENTRAL_INTEGRACOES_HOMOLOG_DATABASE_URL (PostgreSQL local)."); process.exit(2); }
process.env.NODE_ENV = "development";
process.env.TZ = "UTC";
const fs = require("fs");
const path = require("path");
const { criarBanco, semear, montarServicos, PESSOAS, ENV } = require("./centralIntegracoesLocal.cjs");
const express = require("express");
const jwt = require("jsonwebtoken");

const PORTA = Number(process.env.PORTA) || 4620;
const ORIGEM = `http://127.0.0.1:${PORTA}`;
const PORTAL = path.resolve(__dirname, "../../../Portal");
const API_PRODUCAO = "https://venforce-server.onrender.com";

(async () => {
  const pool = await criarBanco(url);
  let { contas } = await semear(pool);
  const { getJwtSecret } = require("../../config/jwtSecret");
  const { authMiddleware } = require("../../middlewares/authMiddleware");
  const { createRouter } = require("../../routes/centralIntegracoesRoutes");
  let local = montarServicos(pool, { env: ENV });
  const estado = { ligada: true, falhar: false, lenta: false };

  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({ "Content-Security-Policy": "connect-src 'self'; form-action 'self'; frame-ancestors 'none'", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
    next();
  });
  app.use(express.json());

  // ── API: a Central inteira e o mínimo que o Shell consulta ──
  const router = () => createRouter({ servico: local.servico, habilitada: () => estado.ligada });
  app.use("/integracoes", (req, res, next) => {
    if (estado.falhar && req.path !== "/config") return res.status(503).json({ ok: false, code: "INDISPONIVEL", erro: "Serviço indisponível (falha simulada)." });
    const seguir = () => router()(req, res, next);
    return estado.lenta ? setTimeout(seguir, 2500) : seguir();
  });
  app.get("/me/avatar", authMiddleware, (req, res) => res.json({ ok: true, avatar: null }));
  app.get("/cliente-imagens", authMiddleware, (req, res) => res.json({ ok: true, imagens: [] }));
  app.get("/chat-ia/status", authMiddleware, (req, res) => res.json({ ok: true, habilitado: false }));
  app.get("/admin/clientes-unificacao/config", authMiddleware, (req, res) => res.json({ ok: true, uiEnabled: false }));
  app.get("/me/context", authMiddleware, async (req, res) => {
    const { resolverEscopoPainel } = require("../../services/painelContas/painelContasAcesso");
    const e = await resolverEscopoPainel(req.user, pool);
    const { rows } = await pool.query("SELECT cliente_id id, count(*)::int n FROM cliente_contas WHERE ativo GROUP BY 1");
    const n = Object.fromEntries(rows.map((r) => [r.id, r.n]));
    res.json({ ok: true, clientes: e.clientes.map((c) => ({ ...c, contasAtivas: n[c.id] || 0 })), squads: e.squads, squadPrincipalId: null });
  });
  app.get("/clientes/:slug/contas", authMiddleware, async (req, res) => {
    const { rows } = await pool.query("SELECT cc.id, cc.cliente_id, cc.marketplace, cc.nome, cc.slug, cc.external_account_id, false AS is_primary, cc.ativo, NULL AS grant, NULL AS base FROM cliente_contas cc JOIN clientes c ON c.id=cc.cliente_id WHERE c.slug=$1 ORDER BY cc.id", [req.params.slug]);
    res.json({ ok: true, contas: rows });
  });

  // ── Controles da homologação (página própria, fora do Portal) ──
  const pessoas = async () => (await pool.query("SELECT u.id, u.nome, u.role, COALESCE(string_agg(s.nome, ', '), '') AS squads FROM users u LEFT JOIN squad_members m ON m.user_id=u.id AND m.ativo LEFT JOIN squads s ON s.id=m.squad_id WHERE u.ativo GROUP BY u.id ORDER BY u.id")).rows;
  app.get("/__local/estado", async (req, res) => res.json({ ...estado, pessoas: await pessoas(), links: [...local.links.keys()].map((id) => { const c = contas.find((x) => x.id === id); return { id, nome: `${c.cliente.nome}, ${c.nome}` }; }) }));
  app.post("/__local/entrar", async (req, res) => {
    const u = (await pessoas()).find((p) => p.id === Number(req.body.id));
    if (!u) return res.status(404).json({});
    return res.json({ token: jwt.sign({ id: u.id }, getJwtSecret(), { expiresIn: "12h" }), user: { id: u.id, nome: u.nome, role: u.role } });
  });
  app.post("/__local/estado", (req, res) => { for (const k of Object.keys(estado)) if (typeof req.body[k] === "boolean") estado[k] = req.body[k]; res.json(estado); });
  app.post("/__local/seller", async (req, res) => {
    const { contaId, acao } = req.body;
    try {
      if (acao === "expirar") { await pool.query("UPDATE shopee_autorizacao_jornadas SET expira_em=NOW()-interval '1 minute' WHERE cliente_conta_id=$1 AND status='ativa'", [contaId]); return res.json({ texto: "O link expirou." }); }
      const r = await local.sellerAutoriza(contaId, { outra: "900777001", de_outra_conta: "900107733" }[acao] || null);
      return res.json({ texto: r.statusCode === 200 ? "O lojista autorizou um aplicativo." : "A autorização foi recusada pelas travas de identidade." });
    } catch (e) { return res.status(409).json({ texto: e.message }); }
  });
  app.post("/__local/reiniciar", async (req, res) => { ({ contas } = await semear(pool)); local = montarServicos(pool, { env: ENV }); Object.assign(estado, { ligada: true, falhar: false, lenta: false }); res.json({}); });
  app.get("/", (req, res) => res.type("html").send(PAGINA));

  // ── Portal publicado, com o endereço da API trocado pelo local ──
  app.get(/.*/, (req, res) => {
    const arquivo = path.normalize(path.join(PORTAL, decodeURIComponent(req.path)));
    if (!arquivo.startsWith(PORTAL + path.sep) || !fs.existsSync(arquivo) || !fs.statSync(arquivo).isFile()) return res.status(404).type("text").send("Não encontrado");
    if (!/\.(js|html)$/.test(arquivo)) return res.sendFile(arquivo, { cacheControl: false });
    return res.type(path.extname(arquivo)).send(fs.readFileSync(arquivo, "utf8").split(API_PRODUCAO).join(ORIGEM));
  });
  app.use((err, req, res, _next) => { console.error(err.message); res.status(500).json({ ok: false }); });
  app.listen(PORTA, "127.0.0.1", () => console.log(`Homologação local: ${ORIGEM}/  (${contas.length} contas sintéticas; admin = usuário ${PESSOAS.admin})`));
})().catch((e) => { console.error(e.message); process.exit(1); });

const PAGINA = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Homologação local</title>
<script src="/vf-theme.js"></script><link rel="stylesheet" href="/css/vf-tokens-v2.css"><link rel="stylesheet" href="/css/vf-components-v2.css">
<style>main{max-width:680px;margin:32px auto;padding:0 16px;display:grid;gap:24px}h1,h2{margin:0}h2{font-size:1rem}section{display:grid;gap:10px}.l{display:flex;gap:8px;flex-wrap:wrap;align-items:center}p{margin:0}</style></head>
<body class="vf-page"><main><div><h1 class="vf-page-header__title">Central de Integrações, homologação local</h1><p class="vf-page-header__subtitle">Servidor e regras reais sobre um banco local com contas inventadas. Nada aqui alcança produção nem marketplace.</p></div>
<section><h2>Entrar como</h2><div class="l"><select id="p" class="vf-select" style="flex:1;min-width:240px"></select><button class="vf-btn vf-btn--primary" id="entrar">Abrir a Central</button></div></section>
<section><h2>Lojista de mentira</h2><p>Gere um link pela Central; a conta aparece aqui.</p><div class="l"><select id="c" class="vf-select" style="flex:1;min-width:240px"></select></div>
<div class="l"><button class="vf-btn" data-s="autorizar">Autoriza o próximo app</button><button class="vf-btn" data-s="outra">Entra com outra loja</button><button class="vf-btn" data-s="de_outra_conta">Usa loja de outra conta</button><button class="vf-btn" data-s="expirar">Deixa o link expirar</button></div></section>
<section><h2>Condições</h2><label class="vf-switch"><input type="checkbox" id="ligada">Recurso ligado (flag)</label><label class="vf-switch"><input type="checkbox" id="falhar">API da Central fora do ar</label><label class="vf-switch"><input type="checkbox" id="lenta">API lenta</label></section>
<div class="l"><button class="vf-btn" id="reiniciar">Recriar os dados</button><span id="m" role="status"></span></div></main>
<script>const $=(i)=>document.getElementById(i);const post=(u,b)=>fetch(u,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b||{})}).then((r)=>r.json());
const op=(v,t)=>{const o=document.createElement("option");o.value=v;o.textContent=t;return o};
async function ler(){const e=await (await fetch("/__local/estado")).json();const a=$("p").value,b=$("c").value;$("p").replaceChildren(...e.pessoas.map((u)=>op(u.id,u.nome+" ("+(u.role==="admin"?"admin":u.squads||u.role+", sem carteira")+")")));if(a)$("p").value=a;
$("c").replaceChildren(...(e.links.length?e.links.map((x)=>op(x.id,x.nome)):[op("","Nenhum link gerado ainda")]));if(b)$("c").value=b;for(const k of ["ligada","falhar","lenta"])$(k).checked=e[k];}
$("entrar").onclick=async()=>{const r=await post("/__local/entrar",{id:$("p").value});localStorage.setItem("vf-token",r.token);localStorage.setItem("vf-user",JSON.stringify(r.user));sessionStorage.clear();location.href="/central-integracoes.html"};
document.querySelectorAll("[data-s]").forEach((x)=>x.onclick=async()=>{if(!$("c").value)return;$("m").textContent=(await post("/__local/seller",{contaId:Number($("c").value),acao:x.dataset.s})).texto});
for(const k of ["ligada","falhar","lenta"])$(k).onchange=()=>post("/__local/estado",{[k]:$(k).checked});$("reiniciar").onclick=async()=>{await post("/__local/reiniciar");$("m").textContent="Dados recriados.";ler()};ler();addEventListener("focus",ler);</script></body></html>`;
