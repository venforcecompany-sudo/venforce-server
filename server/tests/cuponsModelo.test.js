// Contrato comum de cupons: whitelist, null≠0, ações por estado, erro serializável.
// Rodar: cd server && node tests/cuponsModelo.test.js
const assert = require("assert");
const m = require("../services/cupons/cuponsModelo");

function ok(nome, fn) {
  fn();
  console.log("✓", nome);
}

ok("montarCupom: whitelist e null nunca vira 0", () => {
  const c = m.montarCupom({
    marketplace: "meli", id: "C-MLB1", nome: "X", status_exibicao: "ativo",
    orcamento: null, saldo: undefined, usos: "", valor: "10", token: "segredo", access_token: "x",
  });
  assert.strictEqual(c.orcamento, null);
  assert.strictEqual(c.saldo, null);
  assert.strictEqual(c.usos, null);
  assert.strictEqual(c.valor, 10);
  assert.ok(!("token" in c) && !("access_token" in c));
  assert.deepStrictEqual(Object.keys(c).sort(), [
    "acoes", "aplicacao", "audiencia", "audiencia_bruta", "audiencia_origem", "codigo", "criado_pela_plataforma",
    "desconto_concedido", "desconto_maximo",
    "detalhe_completo", "escopo", "exclusivo_minha_pagina", "fim", "id", "inicio", "itens_total", "limite_usos",
    "marketplace", "motivo_somente_leitura", "nome", "orcamento", "publico", "renovacao_automatica", "saldo",
    "somente_leitura", "status_exibicao", "status_origem", "tipo", "todos_anuncios", "usos", "valor", "valor_minimo",
  ].sort());
});

ok("ADENDO 5: desconto_concedido = orcamento - saldo; null nunca vira 0 inventado", () => {
  const base = { marketplace: "meli", id: "C-MLB1" };
  assert.strictEqual(m.montarCupom({ ...base, orcamento: 10000, saldo: 3352 }).desconto_concedido, 6648);
  assert.strictEqual(m.montarCupom({ ...base, orcamento: 10000, saldo: null }).desconto_concedido, null);
  assert.strictEqual(m.montarCupom({ ...base, orcamento: 10000, saldo: undefined }).desconto_concedido, null);
  assert.strictEqual(m.montarCupom({ ...base, orcamento: null, saldo: 3352 }).desconto_concedido, null);
  assert.strictEqual(m.montarCupom({ ...base, orcamento: null, saldo: null }).desconto_concedido, null);
  assert.strictEqual(m.montarCupom({ ...base, orcamento: 100, saldo: 150 }).desconto_concedido, null, "saldo > orcamento → null");
  assert.strictEqual(m.montarCupom({ ...base, orcamento: 500, saldo: 500 }).desconto_concedido, 0, "gasto integral é fato: 0");
  assert.strictEqual(m.montarCupom({ ...base, orcamento: 500, saldo: 0 }).desconto_concedido, 500);
  assert.strictEqual(m.montarCupom({ ...base, orcamento: 100.1, saldo: 50.05 }).desconto_concedido, 50.05, "arredonda a centavos (sem ruído de ponto flutuante)");
  assert.strictEqual(m.montarCupom({ ...base }).desconto_concedido, null, "ausentes → null");
  assert.strictEqual(m.montarCupom({ marketplace: "shopee", id: "9", orcamento: 300, saldo: 120 }).desconto_concedido, 180);
  assert.strictEqual(m.montarCupom({ marketplace: "shopee", id: "9" }).desconto_concedido, null);
});

ok("ações por estado; sem pausar; plataforma sem ações", () => {
  assert.deepStrictEqual(m.acoesPara("agendado"), ["editar", "excluir"]);
  assert.deepStrictEqual(m.acoesPara("ativo"), ["editar", "encerrar"]);
  assert.deepStrictEqual(m.acoesPara("encerrado"), []);
  assert.deepStrictEqual(m.acoesPara("qualquer"), []);
  assert.deepStrictEqual(m.acoesPara("ativo", { criadoPelaPlataforma: true }), []);
  for (const lista of Object.values(m.ACOES_POR_STATUS)) {
    assert.ok(!lista.includes("pausar") && !lista.includes("retomar"));
  }
});

ok("valores fora do domínio viram null/desconhecido", () => {
  const c = m.montarCupom({ marketplace: "shopee", id: 7, status_exibicao: "pausado", tipo: "coins", inicio: "lixo" });
  assert.strictEqual(c.id, "7");
  assert.strictEqual(c.status_exibicao, "desconhecido");
  assert.strictEqual(c.tipo, null);
  assert.strictEqual(c.inicio, null);
  assert.throws(() => m.montarCupom({ marketplace: "tiktok", id: "1" }), TypeError);
  assert.throws(() => m.montarCupom({ marketplace: "meli", id: " " }), TypeError);
});

ok("CuponsError: status padrão e toJSON sem stack", () => {
  const e = m.erroCupons("SHOPEE_VOUCHER_NAO_LIBERADO", { dica: "liberar voucher no gateway" });
  assert.strictEqual(e.status, 503);
  const j = JSON.parse(JSON.stringify(e));
  assert.deepStrictEqual(j, { ok: false, code: "SHOPEE_VOUCHER_NAO_LIBERADO", erro: "Cupons Shopee ainda não liberados.", dica: "liberar voucher no gateway" });
  assert.strictEqual(m.erroCupons("CODIGO_QUE_NAO_EXISTE").status, 500);
});

ok("ADENDO 2: audiência normalizada e tolerante", () => {
  assert.deepStrictEqual(m.normalizarAudiencia("abandoned_cart"), { audiencia: "carrinho_abandonado", audiencia_bruta: "abandoned_cart" });
  assert.deepStrictEqual(m.normalizarAudiencia(" New Followers "), { audiencia: "novos_seguidores", audiencia_bruta: "new_followers" });
  assert.deepStrictEqual(m.normalizarAudiencia(null), { audiencia: null, audiencia_bruta: null });
  assert.deepStrictEqual(m.normalizarAudiencia("<script>x</script>"), { audiencia: "desconhecida", audiencia_bruta: "scriptxscript" });
  assert.strictEqual(m.normalizarAudiencia("algo_novo_do_ml").audiencia, "desconhecida");
});

ok("ADENDO 2: montarCupom genérico (fail-closed) só libera audiência 'todos'; resto somente leitura", () => {
  const base = { marketplace: "meli", id: "C-MLB1", status_exibicao: "ativo" };
  const comum = m.montarCupom({ ...base, audiencia: "todos" });
  assert.deepStrictEqual(comum.acoes, ["editar", "encerrar"]);
  assert.strictEqual(comum.somente_leitura, false);
  assert.strictEqual(comum.exclusivo_minha_pagina, false);
  for (const aud of ["carrinho_abandonado", "seguidores", "desconhecida", null, "valor_que_nao_existe"]) {
    const c = m.montarCupom({ ...base, audiencia: aud });
    assert.deepStrictEqual(c.acoes, [], String(aud));
    assert.strictEqual(c.somente_leitura, true, String(aud));
    assert.ok(c.motivo_somente_leitura, String(aud));
  }
  const exclusivo = m.montarCupom({ ...base, audiencia: "carrinho_abandonado", aplicacao: "automatica", renovacao_automatica: true, todos_anuncios: true });
  assert.strictEqual(exclusivo.exclusivo_minha_pagina, true);
  assert.strictEqual(exclusivo.aplicacao, "automatica");
  assert.strictEqual(exclusivo.renovacao_automatica, true);
  assert.strictEqual(m.montarCupom({ ...base }).exclusivo_minha_pagina, null);
  const plataforma = m.montarCupom({ ...base, audiencia: "todos", criado_pela_plataforma: true });
  assert.deepStrictEqual(plataforma.acoes, []);
  assert.strictEqual(plataforma.somente_leitura, true);
  const desconhecida = m.montarCupom({ ...base, audiencia: "xpto", audiencia_bruta: "xpto" });
  assert.strictEqual(desconhecida.audiencia, "desconhecida");
  assert.strictEqual(desconhecida.audiencia_bruta, "xpto");
});

ok("ADENDO 2: nomes antigos teto/minimo aceitos na entrada, saída canônica; booleanos estritos", () => {
  const c = m.montarCupom({ marketplace: "shopee", id: "9", teto: 50, minimo: "100", renovacao_automatica: "true", todos_anuncios: 1, aplicacao: "manual" });
  assert.strictEqual(c.desconto_maximo, 50);
  assert.strictEqual(c.valor_minimo, 100);
  assert.ok(!("teto" in c) && !("minimo" in c));
  assert.strictEqual(c.renovacao_automatica, null);
  assert.strictEqual(c.todos_anuncios, null);
  assert.strictEqual(c.aplicacao, null);
  assert.strictEqual(m.montarCupom({ marketplace: "meli", id: "C-MLB2", desconto_maximo: null, teto: 9 }).desconto_maximo, null);
});

ok("ADENDO 2b: audiência pelo nome é só heurística", () => {
  const casos = [
    ["Cupom para carrinhos abandonados", "carrinho_abandonado"], ["Meus seguidores", "seguidores"],
    ["novos seguidores set", "novos_seguidores"], ["Novos Seguidores", "novos_seguidores"], ["Seguidores", "seguidores"],
    ["Black Friday 10%", null], ["", null], [null, null],
  ];
  for (const [nome, esperado] of casos) assert.strictEqual(m.audienciaPorNome(nome), esperado, String(nome));
  assert.deepStrictEqual(m.resolverAudiencia({ nome: "Meus seguidores" }), { audiencia: "seguidores", audiencia_bruta: null, audiencia_origem: "nome" });
  assert.deepStrictEqual(m.resolverAudiencia({ nome: "Natal 2026" }), { audiencia: "desconhecida", audiencia_bruta: null, audiencia_origem: null });
  // campo vence o nome
  assert.deepStrictEqual(m.resolverAudiencia({ bruto: "all", nome: "Meus seguidores" }), { audiencia: "todos", audiencia_bruta: "all", audiencia_origem: "campo" });
  // heurística nunca torna gerenciável
  const c = m.montarCupom({ marketplace: "meli", id: "C-MLB6897079", status_exibicao: "ativo", ...m.resolverAudiencia({ nome: "Natal" }) });
  assert.deepStrictEqual(c.acoes, []);
  assert.strictEqual(c.audiencia, "desconhecida");
  assert.strictEqual(c.audiencia_origem, null);
  const s2 = m.montarCupom({ marketplace: "meli", id: "C-MLB1", ...m.resolverAudiencia({ nome: "Seguidores" }) });
  assert.strictEqual(s2.audiencia_origem, "nome");
  assert.strictEqual(s2.exclusivo_minha_pagina, true);
});

ok("Luna Onda 1 #3: aliases permissivos NÃO viram 'todos'", () => {
  for (const v of ["public", "general", "everyone", "all_buyers", "ALL BUYERS"]) {
    assert.strictEqual(m.normalizarAudiencia(v).audiencia, "desconhecida", v);
    assert.deepStrictEqual(m.montarCupom({ marketplace: "meli", id: "C-MLB1", status_exibicao: "ativo", ...m.resolverAudiencia({ bruto: v }) }).acoes, [], v);
  }
  assert.strictEqual(m.normalizarAudiencia("all").audiencia, "todos");
  assert.strictEqual(m.normalizarAudiencia(" ALL ").audiencia, "todos");
});

ok("ADENDO 3: flag lida do env, só 'true' liga", () => {
  assert.strictEqual(m.escritaHabilitada({}), false);
  for (const v of ["1", "TRUE", "yes", " true", "false", ""]) assert.strictEqual(m.escritaHabilitada({ CUPONS_ESCRITA_HABILITADA: v }), false, v);
  assert.strictEqual(m.escritaHabilitada({ CUPONS_ESCRITA_HABILITADA: "true" }), true);
  const antes = process.env.CUPONS_ESCRITA_HABILITADA;
  process.env.CUPONS_ESCRITA_HABILITADA = "true"; assert.strictEqual(m.escritaHabilitada(), true);
  delete process.env.CUPONS_ESCRITA_HABILITADA; assert.strictEqual(m.escritaHabilitada(), false);
  if (antes !== undefined) process.env.CUPONS_ESCRITA_HABILITADA = antes;
  assert.strictEqual(new m.CuponsError("ESCRITA_DESABILITADA").toJSON().code, "ESCRITA_DESABILITADA");
});

ok("ADENDO 5 §A: regra de escrita ML (qualquer cupom não-plataforma, inclusive exclusivo)", () => {
  const base = (x) => m.montarCupom({ marketplace: "meli", id: "C1", status_exibicao: "ativo", ...x });
  // não-VenForce + comum → ações; criado_pela_venforce é só informativo
  const comum = base({});
  const a = m.aplicarRegraEscritaMl(comum, {});
  assert.deepStrictEqual(a.acoes, ["editar", "encerrar"]);
  assert.strictEqual(a.somente_leitura, false);
  assert.strictEqual(a.motivo_somente_leitura, null);
  assert.strictEqual(a.criado_pela_venforce, false);
  assert.strictEqual(a.exclusivo, false);
  assert.strictEqual(a.confirmacao_reforcada, false);
  const b = m.aplicarRegraEscritaMl(comum, { criadoPelaVenforce: true });
  assert.deepStrictEqual(b.acoes, ["editar", "encerrar"]);
  assert.strictEqual(b.criado_pela_venforce, true);
  assert.strictEqual(b.exclusivo, false);
  assert.strictEqual(b.confirmacao_reforcada, false);
  // plataforma → somente leitura, sem ações
  const plat = m.aplicarRegraEscritaMl(base({ criado_pela_plataforma: true }), { criadoPelaVenforce: true });
  assert.deepStrictEqual(plat.acoes, []);
  assert.strictEqual(plat.somente_leitura, true);
  assert.strictEqual(plat.motivo_somente_leitura, m.MOTIVO_SOMENTE_LEITURA.plataforma);
  assert.strictEqual(plat.exclusivo, false);
  assert.strictEqual(plat.confirmacao_reforcada, false);
  // cada audiência exclusiva, por status: ações do status + confirmacao_reforcada:true
  for (const aud of m.AUDIENCIAS_EXCLUSIVAS) {
    const ag = m.aplicarRegraEscritaMl(base({ audiencia: aud, status_exibicao: "agendado" }), {});
    assert.deepStrictEqual(ag.acoes, ["editar", "excluir"], `${aud}/agendado`);
    assert.strictEqual(ag.somente_leitura, false, `${aud}/agendado`);
    assert.strictEqual(ag.motivo_somente_leitura, null, `${aud}/agendado`);
    assert.strictEqual(ag.exclusivo, true, `${aud}/agendado`);
    assert.strictEqual(ag.confirmacao_reforcada, true, `${aud}/agendado`);
    const at = m.aplicarRegraEscritaMl(base({ audiencia: aud, status_exibicao: "ativo" }), {});
    assert.deepStrictEqual(at.acoes, ["editar", "encerrar"], `${aud}/ativo`);
    assert.strictEqual(at.exclusivo, true, `${aud}/ativo`);
    assert.strictEqual(at.confirmacao_reforcada, true, `${aud}/ativo`);
    const en = m.aplicarRegraEscritaMl(base({ audiencia: aud, status_exibicao: "encerrado" }), {});
    assert.deepStrictEqual(en.acoes, [], `${aud}/encerrado`);
    assert.strictEqual(en.exclusivo, true, `${aud}/encerrado`);
    assert.strictEqual(en.confirmacao_reforcada, true, `${aud}/encerrado`);
  }
  const seg = base(m.resolverAudiencia({ nome: "Meus seguidores" }));
  assert.deepStrictEqual(m.aplicarRegraEscritaMl(seg, { criadoPelaVenforce: true }).acoes, ["editar", "encerrar"]);
  // Shopee: regra ML não se aplica (devolve o mesmo objeto)
  const sh = { marketplace: "shopee", acoes: ["editar"] };
  assert.strictEqual(m.aplicarRegraEscritaMl(sh, {}), sh);
  // não muta a entrada
  assert.deepStrictEqual(comum.acoes, []);
  assert.ok(!("exclusivo" in comum));
});

ok("ADENDO 5: audiência desconhecida não é exclusiva; exclusivo_minha_pagina/capability não bloqueia", () => {
  const base = (x) => m.montarCupom({ marketplace: "meli", id: "C-MLB7264648", codigo: "ABC", status_exibicao: "agendado", ...x });
  // Exatamente o caso ao vivo: com código, sem campo de audiência, nome sem padrão.
  const vivo = base(m.resolverAudiencia({ nome: "Cupom teste VenForce" }));
  assert.strictEqual(vivo.audiencia, "desconhecida");
  assert.strictEqual(vivo.exclusivo_minha_pagina, null, "desconhecida → exclusivo null");
  // venforce + desconhecida → ações liberadas (inclui excluir no agendado), sem selo exclusivo
  const vf = m.aplicarRegraEscritaMl(vivo, { criadoPelaVenforce: true });
  assert.deepStrictEqual(vf.acoes, ["editar", "excluir"]);
  assert.strictEqual(vf.somente_leitura, false);
  assert.strictEqual(vf.motivo_somente_leitura, null);
  assert.strictEqual(vf.criado_pela_venforce, true);
  assert.strictEqual(vf.exclusivo, false);
  assert.strictEqual(vf.confirmacao_reforcada, false);
  // não-venforce + desconhecida → também com ações (origem é só informativa)
  const terc = m.aplicarRegraEscritaMl(vivo, { criadoPelaVenforce: false });
  assert.deepStrictEqual(terc.acoes, ["editar", "excluir"]);
  assert.strictEqual(terc.somente_leitura, false);
  assert.strictEqual(terc.motivo_somente_leitura, null);
  assert.strictEqual(terc.criado_pela_venforce, false);
  assert.strictEqual(terc.exclusivo, false);
  assert.strictEqual(terc.confirmacao_reforcada, false);
  // audiência null idem
  assert.deepStrictEqual(m.aplicarRegraEscritaMl(base({}), { criadoPelaVenforce: true }).acoes, ["editar", "excluir"]);
  assert.deepStrictEqual(m.aplicarRegraEscritaMl(base({}), {}).acoes, ["editar", "excluir"]);
  // exclusivo explícito do marketplace + audiência desconhecida → ações com confirmação reforçada
  const capab = base({ audiencia: "desconhecida", exclusivo_minha_pagina: true });
  const rCap = m.aplicarRegraEscritaMl(capab, { criadoPelaVenforce: false });
  assert.deepStrictEqual(rCap.acoes, ["editar", "excluir"]);
  assert.strictEqual(rCap.somente_leitura, false);
  assert.strictEqual(rCap.exclusivo, true);
  assert.strictEqual(rCap.confirmacao_reforcada, true);
  // "todos" → exclusivo false
  assert.strictEqual(base({ audiencia: "todos" }).exclusivo_minha_pagina, false);
  assert.deepStrictEqual([...m.AUDIENCIAS_EXCLUSIVAS].sort(), ["afiliados", "carrinho_abandonado", "live", "novos_seguidores", "recompra", "seguidores", "video"]);
  // Shopee: genérico (montarCupom) segue fail-closed e a regra ML não se aplica
  const sh = m.montarCupom({ marketplace: "shopee", id: "9", status_exibicao: "agendado", audiencia: "seguidores" });
  assert.strictEqual(sh.exclusivo_minha_pagina, true);
  assert.deepStrictEqual(sh.acoes, []);
  assert.strictEqual(sh.somente_leitura, true);
  assert.strictEqual(sh.motivo_somente_leitura, m.MOTIVO_SOMENTE_LEITURA.audiencia);
  assert.strictEqual(m.aplicarRegraEscritaMl(sh, { criadoPelaVenforce: true }), sh);
  const shDesc = m.montarCupom({ marketplace: "shopee", id: "9", status_exibicao: "ativo", audiencia: "desconhecida" });
  assert.strictEqual(shDesc.exclusivo_minha_pagina, null);
  assert.deepStrictEqual(shDesc.acoes, []);
  assert.strictEqual(shDesc.somente_leitura, true);
});

ok("resumir", () => {
  const r = m.resumir([{ status_exibicao: "ativo" }, { status_exibicao: "agendado" }, { status_exibicao: "ativo" }, { status_exibicao: "desconhecido" }]);
  assert.deepStrictEqual(r, { total: 4, agendados: 1, ativos: 2, encerrados: 0, excluidos: 0 });
});

console.log("✓ cuponsModelo");
