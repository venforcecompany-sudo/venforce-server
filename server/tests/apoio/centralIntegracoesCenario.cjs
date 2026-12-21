// Cenário sintético da Central de Integrações (testes e homologação local).
// Clientes, lojas, pessoas e números são inventados; os IDs usam faixas
// reservadas (900xxxxxx Shopee, 80xxxxxxx ML). Datas relativas a `agora`.

const MIN = 60_000;
const H = 60 * MIN;
const DIA = 24 * H;

const SQUADS = [{ id: 1, nome: "Squad Litoral" }, { id: 2, nome: "Squad Serra" }, { id: 3, nome: "Squad Vale" }];
const GESTORES = [
  { id: 1, nome: "Helena Prado", squadId: 1 }, { id: 2, nome: "Caio Menezes", squadId: 1 },
  { id: 3, nome: "Bianca Toledo", squadId: 2 }, { id: 4, nome: "Rafael Nunes", squadId: 2 },
  { id: 5, nome: "Lívia Arantes", squadId: 3 }, { id: 6, nome: "Diego Sampaio", squadId: 3 },
];

function criarCenario(agora) {
  const em = (delta) => new Date(agora + delta).toISOString();
  let grantId = 400;

  // ── Grants ──
  // Shopee: acesso de 4 h, renovado pelo worker ~25 min antes de vencer.
  const ok = (dias, minRefresh, x = {}) => ({
    id: ++grantId, status: "active", autorizadoEm: em(-dias * DIA), ultimoRefreshEm: em(-minRefresh * MIN), ultimaTentativaEm: em(-minRefresh * MIN),
    expiraEm: em(4 * H - minRefresh * MIN), refreshTokenPresente: true, ultimoErroRefresh: null, origem: "unificada", ...x,
  });
  const novo = (minAtras, x = {}) => ok(minAtras / 1440, 0, { ultimoRefreshEm: null, ultimaTentativaEm: null, expiraEm: em(4 * H - minAtras * MIN), ...x });
  const legado = (dias, min) => ok(dias, min, { origem: "individual" });
  const revogado = (dias, diasFora) => ok(dias, 0, { status: "revoked", ultimoRefreshEm: em(-diasFora * DIA), ultimaTentativaEm: em(-diasFora * DIA), expiraEm: em(-diasFora * DIA + 4 * H) });
  const expirado = (dias, diasFora) => ok(dias, 0, { ultimoRefreshEm: em(-diasFora * DIA), ultimaTentativaEm: em(-diasFora * DIA), expiraEm: em(-diasFora * DIA + 4 * H) });
  const falhando = (dias, minExp, codigo = "SHOPEE_TIMEOUT") => ok(dias, 0, { ultimoRefreshEm: em(-4 * H + minExp * MIN), ultimaTentativaEm: em(-6 * MIN), expiraEm: em(minExp * MIN), ultimoErroRefresh: codigo });
  const tres = (dias, min) => ({ erp: ok(dias, min), marketing: ok(dias, min + 1), produto: ok(dias, min + 2) });
  const ml = (dias, min, x = {}) => ({ conta: ok(dias, min, { expiraEm: em(6 * H - min * MIN), falhasRefresh: 0, principal: true, origem: "individual", ...x }) });

  let jornadaId = 90;
  const jornada = (x) => ({ id: ++jornadaId, situacao: "ativa", apps: ["erp", "marketing", "produto"], ultimoAcessoEm: null, concluidoEm: null, shopIdEsperado: null, ...x });
  const concluida = (dias) => jornada({ situacao: "concluida", criadoEm: em(-dias * DIA - 5 * H), expiraEm: em(-dias * DIA + 67 * H), ultimoAcessoEm: em(-dias * DIA), concluidoEm: em(-dias * DIA) });

  // ── Contas ──
  let seqLoja = 100;
  let seqVendedor = 200;
  let contaId = 1200;
  let clienteId = 300;
  const contas = [];
  const clientes = [];

  function cliente(nome, gestorId, ...lista) {
    const c = { id: ++clienteId, nome };
    const gestor = GESTORES.find((g) => g.id === gestorId);
    const squad = SQUADS.find((s) => s.id === gestor.squadId);
    clientes.push({ ...c, gestorId, squadId: squad.id });
    for (const [marketplace, nomeConta, x = {}] of lista) {
      const sh = marketplace === "shopee";
      const lojaId = x.lojaVinculada !== undefined ? x.lojaVinculada : sh ? `900${150000 + ++seqLoja * 37}` : `80${1000000 + ++seqVendedor * 811}`;
      const grants = Object.fromEntries(Object.entries(x.grants || {}).map(([app, g]) => [app, { lojaId, ...g }]));
      const primeiro = Object.values(grants)[0];
      contas.push({
        id: ++contaId, nome: nomeConta, marketplace, ativa: true, cliente: c,
        squad: { id: squad.id, nome: squad.nome }, gestor: { id: gestor.id, nome: gestor.nome },
        lojaVinculada: lojaId, lojaNome: lojaId ? x.lojaNome || nome : null, exigeLojaEsperada: false, lojaSugerida: null,
        verificacao: lojaId && primeiro && x.verificada !== false ? { em: primeiro.autorizadoEm, metodo: sh ? "loja_esperada" : "confirmacao_manual" } : null,
        jornada: null, conflitos: [], solicitacao: null, criadaEm: em(-(x.criada || 60) * DIA), ...x, grants,
        eventos: x.eventos || [],
      });
    }
    return c;
  }

  const S = "shopee";
  const M = "meli";

  // Duas contas do mesmo cliente: uma esperando o seller, outra com grant legado.
  cliente("Ateliê Marisol", 1,
    [S, "Loja principal", { lojaVinculada: "900104033", grants: { erp: novo(38) }, jornada: jornada({ criadoEm: em(-20 * H), expiraEm: em(52 * H), ultimoAcessoEm: em(-36 * MIN), shopIdEsperado: "900104033" }) }],
    [S, "Loja outlet", { lojaNome: "Marisol Outlet", grants: { erp: ok(3, 72), marketing: legado(41, 118), produto: ok(3, 71) }, jornada: concluida(3) }]);
  // Duas operações de clientes distintos: a loja de uma foi autorizada na outra.
  const vinculoCorreto = "900107733";
  cliente("Empório Taperá", 1,
    [S, "Loja principal", { lojaVinculada: null, exigeLojaEsperada: true, lojaSugerida: "900108510", jornada: jornada({ situacao: "revogada", motivoRevogacao: "correcao_vinculo", criadoEm: em(-3 * DIA), expiraEm: em(-6 * H) }),
      conflitos: [{ em: em(-26 * MIN), tipo: "LOJA_EM_OUTRA_CONTA", app: "erp", shopIdEsperado: "900108510", shopIdRecebido: vinculoCorreto, contaConflitante: 1205 }],
      eventos: [{ em: em(-28 * MIN), tipo: "autorizacao_iniciada", texto: "Seller abriu o link unificado" }] }],
    [M, "Conta principal", { grants: ml(210, 95) }]);
  cliente("Taperá Atacado", 3, [S, "Loja principal", { lojaVinculada: vinculoCorreto, lojaNome: "Taperá Atacado", grants: { erp: novo(95), marketing: novo(95), produto: novo(93) }, jornada: concluida(0.06) }]);
  cliente("Casa Bruma", 1,
    [S, "Loja principal", { grants: { erp: revogado(88, 2), marketing: ok(88, 44), produto: ok(88, 43) }, jornada: concluida(88) }],
    [M, "Conta principal", { grants: ml(320, 40) }]);
  cliente("Ótica Farol Azul", 2,
    [S, "Loja principal", { grants: { marketing: legado(52, 101) } }],
    [M, "Conta principal", { grants: ml(150, 210) }],
    [M, "Conta Full", { lojaNome: "Farol Azul Lentes", grants: ml(149, 33) }]);
  cliente("Papelaria Cata-vento", 1, [S, "Loja principal", { grants: tres(24, 65), verificada: false }]);
  cliente("Rede Capim-limão", 2,
    [S, "Matriz", { grants: tres(61, 12), jornada: concluida(61) }],
    [S, "Filial Sul", { lojaNome: "Capim-limão Sul", grants: { erp: falhando(61, 47), marketing: ok(61, 130), produto: ok(61, 129) }, jornada: concluida(61) }],
    [M, "Matriz", { grants: ml(400, 55) }]);
  cliente("Botica Serra Clara", 3, [S, "Loja principal", { grants: { erp: falhando(30, -22, "SHOPEE_UPSTREAM_5XX"), marketing: falhando(30, -20, "SHOPEE_UPSTREAM_5XX"), produto: ok(30, 90) }, jornada: concluida(30) }]);
  cliente("Vila das Panelas", 2, [M, "Conta principal", { grants: ml(280, 0, { ultimoRefreshEm: em(-9 * H), ultimaTentativaEm: em(-18 * MIN), expiraEm: em(-3 * H), ultimoErroRefresh: "HTTP_500", falhasRefresh: 4 }) }]);
  cliente("Marcenaria Ipê Roxo", 3,
    [S, "Loja principal", { grants: tres(45, 88), jornada: concluida(45) }],
    [M, "Conta principal", { grants: ml(190, 0, { status: "revoked", ultimoRefreshEm: em(-5 * DIA), ultimaTentativaEm: em(-5 * DIA), expiraEm: em(-5 * DIA), ultimoErroRefresh: "invalid_grant" }) }]);
  cliente("Brinquedos Pipoca Doce", 4, [S, "Loja principal", { lojaVinculada: null, criada: 6, jornada: jornada({ criadoEm: em(-5 * DIA), expiraEm: em(-2 * DIA) }) }]);
  cliente("Mundo do Aquário", 4, [S, "Loja principal", { lojaVinculada: null, criada: 1, jornada: jornada({ criadoEm: em(-7 * H), expiraEm: em(65 * H), shopIdEsperado: "900119990" }) }]);
  cliente("Esportes Barravento", 5,
    [S, "Loja principal", { grants: { erp: novo(140), marketing: novo(139), produto: novo(137) }, jornada: concluida(0.09) }],
    [M, "Conta principal", { grants: ml(77, 150) }]);
  cliente("Doceria Flor de Sal", 5, [S, "Loja principal", { lojaVinculada: "900121212", grants: tres(33, 58), jornada: concluida(33),
    conflitos: [{ em: em(-34 * DIA), tipo: "LOJA_DIVERGENTE", app: "erp", shopIdEsperado: "900121212", shopIdRecebido: "900121999" }] }]);
  cliente("Pet Shop Focinho", 5, [S, "Loja principal", { grants: { erp: expirado(96, 33), marketing: expirado(96, 33), produto: expirado(96, 33) }, jornada: concluida(96) }]);
  cliente("Livraria Entrelinhas", 6, [M, "Conta principal", { grants: ml(365, 22) }]);
  cliente("Autopeças Rota Nove", 6,
    [M, "Conta principal", { grants: ml(500, 71) }], [M, "Conta Full", { lojaNome: "Rota Nove Acessórios", grants: ml(120, 180), verificada: false }],
    [S, "Loja principal", { lojaVinculada: "900125500", grants: { marketing: ok(70, 35), produto: ok(70, 34) }, jornada: concluida(70),
      conflitos: [{ em: em(-3 * H), tipo: "LOJA_DIVERGENTE", app: "erp", shopIdEsperado: "900125500", shopIdRecebido: "900125777" }] }]);
  cliente("Cama & Cia Horizonte", 4, [S, "Loja principal", { grants: tres(120, 140), jornada: concluida(120) }], [M, "Conta principal", { grants: ml(260, 12) }]);
  cliente("Ferragens Dois Irmãos", 3, [M, "Conta principal", { grants: ml(340, 125) }]);
  cliente("Joias Lume", 1, [S, "Loja principal", { grants: { erp: ok(58, 27), marketing: ok(58, 26) }, jornada: jornada({ situacao: "expirada", criadoEm: em(-58 * DIA - 2 * H), expiraEm: em(-55 * DIA), ultimoAcessoEm: em(-58 * DIA) }) }]);
  cliente("Eletro Vagalume", 2, [S, "Loja principal", { grants: tres(17, 150), jornada: concluida(17) }], [M, "Conta principal", { grants: ml(95, 64) }]);
  cliente("Tecidos Jacarandá", 6, [S, "Loja principal", { grants: tres(49, 103), jornada: concluida(49) }]);
  cliente("Café Pedra Alta", 5, [S, "Loja principal", { grants: tres(22, 31), jornada: concluida(22) }], [M, "Conta principal", { grants: ml(130, 200) }]);
  cliente("Jardim Orvalho", 4, [M, "Conta principal", { grants: ml(88, 90) }]);
  cliente("Calçados Passo Largo", 6, [S, "Loja principal", { grants: tres(75, 160), jornada: concluida(75) }], [M, "Conta principal", { grants: ml(410, 48) }]);
  cliente("Cosméticos Amora", 3, [S, "Loja principal", { grants: tres(39, 77), jornada: concluida(39) }]);
  cliente("Instrumentos Clave de Sol", 5, [M, "Conta principal", { lojaVinculada: null, criada: 4 }]);
  cliente("Bike Trilha Verde", 2, [S, "Loja principal", { grants: tres(12, 119), jornada: concluida(12) }]);
  cliente("Utilidades Girassol", 6, [S, "Loja principal", { lojaVinculada: null, criada: 2 }]);
  cliente("Móveis Araucária", 4, [S, "Loja principal", { grants: tres(66, 50), jornada: concluida(66) }], [M, "Conta principal", { grants: ml(230, 35) }]);
  // A Shopee desfez a ligação da loja com o ERP: o link unificado não pede de novo.
  cliente("Ferramentaria Bigorna", 1, [S, "Loja principal", { grants: { erp: ok(12, 0, { ultimoRefreshEm: em(-5 * DIA), ultimaTentativaEm: em(-7 * MIN), expiraEm: em(-5 * DIA + 4 * H), ultimoErroRefresh: "SHOPEE_UPSTREAM_4XX:shop_no_linked", origem: "individual" }) } }]);
  // Cliente ainda sem nenhuma conta de marketplace (aparece só em Nova integração).
  cliente("Sabonetes Alecrim", 1);

  return { contas, clientes, jornadaId, grantId };
}

module.exports = { SQUADS, GESTORES, criarCenario };
