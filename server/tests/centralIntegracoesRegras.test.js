// Central de Integrações: matriz de saúde e pendências (funções puras).
const assert = require("assert");
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://127.0.0.1:1/nunca";
const { classificarConta } = require("../services/integracoesCentral/saude");
const { listarPendencias } = require("../services/integracoesCentral/pendencias");
const { resumirParaCadastro } = require("../services/integracoesCentral/estadoCadastro");

const AGORA = Date.parse("2026-12-21T18:00:00Z");
const MIN = 60_000, H = 60 * MIN, D = 24 * H;
const iso = (delta) => new Date(AGORA + delta).toISOString();
const CFG = { workerShopee: true, workerMl: true, fechamentoLiberado: () => true, recorrenciaRelampago: true };

const grant = (extra = {}) => ({
  id: 1, status: "active", lojaId: "111", autorizadoEm: iso(-2 * D), ultimoRefreshEm: iso(-H), ultimaTentativaEm: iso(-H),
  expiraEm: iso(3 * H), refreshTokenPresente: true, ultimoErroRefresh: null, falhasRefresh: 0, ...extra,
});
const shopee = (extra = {}) => ({
  id: 10, nome: "Conta A", marketplace: "shopee", cliente: { id: 1, nome: "Cliente A" }, lojaVinculada: "111", verificacao: null,
  grants: { erp: grant(), marketing: grant(), produto: grant() }, jornada: null, conflitos: [], criadaEm: iso(-30 * D), ...extra,
});
const meli = (g, extra = {}) => ({
  id: 20, nome: "Conta ML", marketplace: "meli", cliente: { id: 1, nome: "Cliente A" }, lojaVinculada: "999", verificacao: null,
  grants: g ? { conta: { id: 5, status: "valid", lojaId: "999", autorizadoEm: iso(-9 * D), ultimoRefreshEm: iso(-H), expiraEm: iso(5 * H), refreshTokenPresente: true, ultimoErroRefresh: null, falhasRefresh: 0, principal: true, ...g } } : {},
  jornada: null, conflitos: [], ...extra,
});
const ver = (conta, cfg = CFG) => { const analise = classificarConta(conta, { agora: AGORA, cfg }); return { analise, pend: listarPendencias(conta, analise, { agora: AGORA }) }; };
const app = (r, a) => r.analise.apps.find((x) => x.app === a);
const cods = (r) => r.pend.map((p) => p.codigo);

const testes = [];
const t = (n, f) => testes.push([n, f]);

t("Shopee em dia: conectado, operacional, identidade não verificada não rebaixa a conta", () => {
  const r = ver(shopee());
  assert.strictEqual(app(r, "erp").estado, "conectado");
  assert.strictEqual(r.analise.situacao, "operacional");
  assert.strictEqual(r.analise.eixos.identidade.estado, "nao_verificada");
  assert.deepStrictEqual(cods(r), ["IDENTIDADE_NAO_CONFIRMADA"]);
  assert.strictEqual(r.pend[0].severidade, "conferir");
});
t("igualdade da loja com o grant não vira identidade verificada", () => {
  assert.strictEqual(ver(shopee()).analise.eixos.identidade.estado, "nao_verificada");
  assert.strictEqual(ver(shopee({ verificacao: { em: iso(-H), metodo: "loja_esperada" } })).analise.eixos.identidade.estado, "verificada");
});
t("primeiro refresh ainda não devido não é erro", () => {
  const g = grant({ autorizadoEm: iso(-H), ultimoRefreshEm: null, ultimaTentativaEm: null });
  const r = ver(shopee({ grants: { erp: g, marketing: g, produto: g }, verificacao: { em: iso(0), metodo: "loja_esperada" } }));
  assert.strictEqual(app(r, "erp").estado, "aguardando_refresh");
  assert.strictEqual(r.analise.situacao, "operacional");
  assert.deepStrictEqual(cods(r), ["PRIMEIRO_REFRESH"]);
  assert.strictEqual(r.pend[0].responsavel, "sistema");
});
t("dentro da janela do worker: renovação próxima, sem pendência", () => {
  const r = ver(shopee({ grants: { erp: grant({ expiraEm: iso(25 * MIN) }), marketing: grant(), produto: grant() } }));
  assert.strictEqual(app(r, "erp").estado, "renovacao_proxima");
  assert.strictEqual(r.analise.eixos.tecnica.estado, "ok");
  assert.ok(!cods(r).includes("RENOVACAO_ATRASADA"));
});
t("janela e tolerância vencidas: atrasada, mas o acesso ainda vale", () => {
  const r = ver(shopee({ grants: { erp: grant({ expiraEm: iso(5 * MIN) }), marketing: grant(), produto: grant() } }));
  assert.strictEqual(app(r, "erp").estado, "renovacao_atrasada");
  assert.strictEqual(app(r, "erp").utilizavel, true);
  assert.strictEqual(r.pend[0].codigo, "RENOVACAO_ATRASADA");
  assert.strictEqual(r.pend[0].severidade, "risco");
});
t("acesso vencido sem erro: atrasada e capacidade parada", () => {
  const r = ver(shopee({ grants: { erp: grant({ expiraEm: iso(-MIN) }), marketing: grant(), produto: grant() } }));
  assert.strictEqual(app(r, "erp").utilizavel, false);
  assert.strictEqual(r.pend[0].severidade, "interrompe");
  assert.strictEqual(r.analise.capacidades.find((c) => c.id === "fechamento").estado, "indisponivel");
});
t("30 dias sem renovar: expirado, exige o seller", () => {
  const r = ver(shopee({ grants: { erp: grant({ autorizadoEm: iso(-60 * D), ultimoRefreshEm: iso(-31 * D), expiraEm: iso(-31 * D) }), marketing: grant(), produto: grant() } }));
  assert.strictEqual(app(r, "erp").estado, "expirado");
  assert.strictEqual(app(r, "erp").exigeSeller, true);
  assert.strictEqual(r.pend[0].codigo, "APP_DESCONECTADO");
  assert.strictEqual(r.pend[0].acao, "gerar_link");
});
t("grant revogado", () => {
  const r = ver(shopee({ grants: { erp: grant({ status: "revoked" }), marketing: grant(), produto: grant() } }));
  assert.strictEqual(app(r, "erp").estado, "revogado");
  assert.strictEqual(r.analise.situacao, "restricao");
});
t("recusa definitiva do refresh exige seller; falha passageira não", () => {
  const f = (e) => app(ver(shopee({ grants: { erp: grant({ ultimoErroRefresh: e }), marketing: grant(), produto: grant() } })), "erp");
  assert.strictEqual(f("SHOPEE_UPSTREAM_4XX:invalid_refresh_token").exigeSeller, true);
  const p = f("SHOPEE_TIMEOUT");
  assert.strictEqual(p.estado, "falha_renovacao");
  assert.strictEqual(p.exigeSeller, false);
  assert.strictEqual(p.utilizavel, true);
});
t("loja desvinculada na Shopee: exige o lojista e o link unificado volta a pedir o app", () => {
  const r = ver(shopee({ grants: { erp: grant({ ultimoErroRefresh: "SHOPEE_UPSTREAM_4XX:shop_no_linked", expiraEm: iso(-5 * D), ultimoRefreshEm: iso(-5 * D) }) } }));
  const a = app(r, "erp");
  assert.strictEqual(a.motivo, "LOJA_DESVINCULADA");
  assert.strictEqual(a.exigeSeller, true);
  assert.strictEqual(a.linkUnificado, true);
  assert.strictEqual(a.estado, "falha_renovacao");
  const p = r.pend.find((x) => x.codigo === "APP_DESCONECTADO");
  assert.strictEqual(p.acao, "gerar_link");
  assert.strictEqual(p.severidade, "interrompe");
});
t("cadastro: estado por conta usa a mesma régua da Central", () => {
  const cad = (conta) => { const r = ver(conta); return resumirParaCadastro({ conta, analise: r.analise, pendencias: r.pend }); };
  const ok = cad(shopee({ verificacao: { metodo: "loja_esperada", em: iso(-D) } }));
  assert.deepStrictEqual([ok.estado.code, ok.prioridade, ok.progresso], ["conectada", 0, { conectados: 3, total: 3 }]);
  const conferir = cad(shopee());
  assert.deepStrictEqual([conferir.estado.code, conferir.prioridade, conferir.pendencia.precisaAcao], ["identidade_nao_verificada", 0, false]);
  const dois = cad(shopee({ grants: { erp: grant(), marketing: grant() } }));
  assert.deepStrictEqual([dois.estado.code, dois.progresso.conectados, dois.prioridade], ["parcial", 2, 1]);
  const nada = cad(shopee({ lojaVinculada: null, grants: {} }));
  assert.deepStrictEqual([nada.estado.code, nada.prioridade, nada.pendencia.severidade], ["sem_conexao", 1, "cobertura"]);
  const revogada = cad(shopee({ grants: { erp: grant({ status: "revoked" }), marketing: grant(), produto: grant() } }));
  assert.deepStrictEqual([revogada.estado.code, revogada.prioridade], ["autorizacao_revogada", 2]);
  const desligada = cad(shopee({ grants: { erp: grant({ ultimoErroRefresh: "SHOPEE_UPSTREAM_4XX:shop_no_linked" }), marketing: grant(), produto: grant() } }));
  assert.deepStrictEqual([desligada.estado.code, desligada.pendencia.acao], ["falha_conexao", "gerar_link"]);
  const rede = cad(shopee({ grants: { erp: grant({ ultimoErroRefresh: "GATEWAY_TIMEOUT", ultimaTentativaEm: iso(-5 * MIN) }), marketing: grant(), produto: grant() } }));
  assert.notStrictEqual(rede.estado.code, "autorizacao_revogada", "rede fora não vira revogação");
  const ml = cad(meli({}));
  assert.deepStrictEqual([ml.estado.code, ml.apps.length], ["identidade_nao_verificada", 1]);
  assert.ok(!/token|_enc|hash|secret|partner_key/i.test(JSON.stringify([ok, ml])));
});
t("status desconhecido permanece desconhecido", () => {
  assert.strictEqual(app(ver(meli({ status: "algo_novo" })), "conta").estado, "desconhecido");
});
t("conta sem nenhum grant: uma pendência só, sem falar em parada", () => {
  const r = ver(shopee({ grants: {}, lojaVinculada: null }));
  assert.strictEqual(app(r, "erp").estado, "sem_autorizacao");
  assert.strictEqual(r.analise.situacao, "desconectada");
  assert.strictEqual(r.analise.eixos.identidade.estado, "sem_vinculo");
  assert.deepStrictEqual(cods(r), ["CONTA_SEM_AUTORIZACAO"]);
  assert.strictEqual(r.pend[0].severidade, "cobertura");
});
t("vários apps nunca autorizados viram uma pendência", () => {
  const r = ver(shopee({ grants: { erp: grant() }, verificacao: { em: iso(0), metodo: "loja_esperada" } }));
  assert.deepStrictEqual(cods(r), ["APP_NAO_AUTORIZADO"]);
  assert.deepStrictEqual(r.pend[0].apps, ["marketing", "produto"]);
});
t("jornada parcial: aguardando, e absorve os apps pedidos", () => {
  const jornada = { id: 1, status: "ativa", apps: ["erp", "marketing", "produto"], criadoEm: iso(-H), expiraEm: iso(70 * H), ultimoAcessoEm: null, shopIdEsperado: "111" };
  const r = ver(shopee({ grants: { erp: grant() }, jornada, verificacao: { em: iso(0), metodo: "loja_esperada" } }));
  assert.strictEqual(r.analise.situacao, "aguardando");
  assert.deepStrictEqual(cods(r), ["AUTORIZACAO_EM_ANDAMENTO"]);
  assert.strictEqual(r.pend[0].acao, "acompanhar_link");
});
t("conta sem vínculo com link e loja esperada: identidade em confirmação", () => {
  const jornada = { id: 1, status: "ativa", apps: ["erp"], criadoEm: iso(-H), expiraEm: iso(H), shopIdEsperado: "222" };
  assert.strictEqual(ver(shopee({ grants: {}, lojaVinculada: null, jornada })).analise.eixos.identidade.estado, "em_confirmacao");
});
t("link vencido pelo relógio", () => {
  const jornada = { id: 1, status: "ativa", apps: ["erp"], criadoEm: iso(-80 * H), expiraEm: iso(-H), shopIdEsperado: null };
  const r = ver(shopee({ grants: {}, lojaVinculada: null, jornada }));
  assert.strictEqual(r.analise.jornadaSituacao, "expirada");
  assert.deepStrictEqual(cods(r), ["LINK_EXPIRADO"]);
});
const conflito = (extra = {}) => ({ em: iso(-H), tipo: "LOJA_EM_OUTRA_CONTA", app: "erp", shopIdEsperado: null, shopIdRecebido: "777", ...extra });
t("tentativa rejeitada em conta vinculada NÃO torna o vínculo divergente nem manda gerar link", () => {
  const r = ver(shopee({ conflitos: [conflito({ tipo: "LOJA_DIVERGENTE", shopIdEsperado: "111" })] }));
  assert.strictEqual(r.analise.eixos.identidade.estado, "nao_verificada");
  assert.strictEqual(r.analise.situacao, "operacional");
  const p = r.pend.find((x) => x.codigo === "TENTATIVA_OUTRA_LOJA");
  assert.strictEqual(p.acao, "revisar_vinculo");
  assert.strictEqual(p.severidade, "risco");
});
t("tentativa rejeitada em conta sem vínculo é conflito de identidade", () => {
  const r = ver(shopee({ grants: {}, lojaVinculada: null, conflitos: [conflito()] }));
  assert.strictEqual(r.analise.situacao, "conflito");
  assert.strictEqual(r.analise.eixos.identidade.estado, "sem_vinculo");
  assert.deepStrictEqual(cods(r), ["TENTATIVA_OUTRA_LOJA"]);
  assert.strictEqual(r.pend[0].acao, "revisar_vinculo");
});
t("conflito fecha com autorização, correção de vínculo ou confirmação posterior", () => {
  assert.strictEqual(ver(shopee({ grants: { erp: grant({ autorizadoEm: iso(-10 * MIN) }) }, conflitos: [conflito()] })).analise.conflito, null);
  assert.strictEqual(ver(shopee({ correcaoEm: iso(-10 * MIN), conflitos: [conflito()] })).analise.conflito, null);
  assert.strictEqual(ver(shopee({ verificacao: { em: iso(-10 * MIN), metodo: "confirmacao_manual" }, conflitos: [conflito()] })).analise.conflito, null);
});
t("grant de outra loja é divergência confirmada: não serve dado e bloqueia link", () => {
  const r = ver(shopee({ grants: { erp: grant({ lojaId: "777" }), marketing: grant(), produto: grant() } }));
  assert.strictEqual(r.analise.eixos.identidade.estado, "divergente");
  assert.strictEqual(r.analise.situacao, "conflito");
  assert.strictEqual(app(r, "erp").utilizavel, false);
  assert.strictEqual(r.pend[0].codigo, "VINCULO_DIVERGENTE");
  assert.strictEqual(r.pend[0].severidade, "interrompe");
  assert.strictEqual(r.pend[0].acao, "revisar_vinculo");
});
t("Mercado Livre: um acesso, estados do worker real", () => {
  assert.strictEqual(app(ver(meli({})), "conta").estado, "conectado");
  assert.strictEqual(ver(meli({})).analise.apps.length, 1);
  assert.strictEqual(app(ver(meli({ expiraEm: iso(6 * MIN) })), "conta").estado, "renovacao_proxima");
  assert.strictEqual(app(ver(meli({ expiraEm: iso(-MIN) })), "conta").estado, "renovacao_atrasada");
  assert.strictEqual(app(ver(meli({ status: "revoked" })), "conta").estado, "revogado");
  const f = app(ver(meli({ status: "error", falhasRefresh: 2, ultimoErroRefresh: "timeout", proximaTentativaEm: iso(10 * MIN) })), "conta");
  assert.strictEqual(f.estado, "falha_renovacao");
  assert.strictEqual(f.exigeSeller, false);
  assert.deepStrictEqual(f.proxima, { inicio: AGORA + 10 * MIN, fim: AGORA + 15 * MIN });
});
t("capacidades: piloto e worker desligados não aparecem como disponíveis; sem prova fica não verificada", () => {
  const c = (id, cfg) => ver(shopee(), { ...CFG, ...cfg }).analise.capacidades.find((x) => x.id === id).estado;
  assert.strictEqual(c("fechamento", {}), "disponivel");
  assert.strictEqual(c("fechamento", { fechamentoLiberado: () => false }), "desligada");
  assert.strictEqual(c("automacoes", { recorrenciaRelampago: false }), "desligada");
  assert.strictEqual(c("produtos", {}), "nao_verificada");
  assert.strictEqual(ver(meli({})).analise.capacidades.find((x) => x.id === "ads").estado, "nao_verificada");
  assert.strictEqual(ver(meli({})).analise.capacidades.find((x) => x.id === "central_vendas").estado, "disponivel");
});
t("worker desligado: sem previsão inventada", () => {
  assert.strictEqual(app(ver(shopee(), { ...CFG, workerShopee: false }), "erp").proxima, null);
});
t("pendência tem código, categoria, evidência, impacto, ação, responsável e início", () => {
  for (const p of ver(shopee({ grants: { erp: grant({ status: "revoked" }) }, conflitos: [conflito()] })).pend) {
    for (const k of ["codigo", "tipo", "severidade", "titulo", "evidencia", "impacto", "acao", "responsavel"]) assert.ok(p[k], `${p.codigo}.${k}`);
    assert.ok("desde" in p);
  }
});

let falhas = 0;
for (const [n, f] of testes) { try { f(); console.log(`ok  ${n}`); } catch (e) { falhas++; console.error(`FALHA  ${n}\n   ${e.message.split("\n").slice(0, 6).join("\n   ")}`); } }
console.log(`${testes.length - falhas}/${testes.length}`);
process.exit(falhas ? 1 : 0);
