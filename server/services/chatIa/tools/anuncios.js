// server/services/chatIa/tools/anuncios.js
//
// Tool `anuncios_situacao` — situação do catálogo do Mercado Livre a partir do
// Postgres (`meli_anuncios`), preenchido pelo sync. Somente leitura: usa os
// SELECTs puros de `readers/anunciosReader.js`, sem `ensureSchema`/DDL.
//
// Visões: resumo (contagem por status/saúde), estoque_baixo (estoque <= limiar,
// contando NULL à parte) e pausados_por_motivo (sub_status cru, top 15).
// Frescor honesto: MAX e MIN de `last_synced_at` — não é tempo real (§2.4).

const { numeroOuNull, textoCurto, dataIsoOuNull } = require("../saida");
const { contaParaModelo } = require("../autorizacaoChat");
const reader = require("../readers/anunciosReader");

const AVISO_FRESCOR =
  "Dados de anúncios e estoque vêm do último sync (last_synced_at), não são em tempo real.";

function montarItemEstoque(it) {
  return {
    itemId: it.itemId == null ? null : String(it.itemId),
    titulo: textoCurto(it.titulo, 80),
    sku: it.sku == null ? null : textoCurto(it.sku, 80),
    // null = estoque desconhecido; NUNCA vira 0.
    estoque: numeroOuNull(it.estoque),
    status: it.status || null,
    subStatus: textoCurto(it.subStatus, 80),
    full: it.full == null ? null : it.full === true,
    // vendidos é o total VITALÍCIO (sold_quantity), não vendas recentes.
    vendidosTotal: numeroOuNull(it.vendidosTotal),
    ultimaSync: dataIsoOuNull(it.ultimaSync),
  };
}

async function executar({ args, cliente, conta }, deps) {
  const db = deps.db;
  const visao = args.visao;
  const limiar = Number.isInteger(args.limiar) ? args.limiar : 5;
  const limite = Number.isInteger(args.limite) ? args.limite : 15;

  const contaId = conta ? conta.id : null;
  const escopo = conta ? "conta" : "cliente_sem_conta";
  const contaPublica = conta ? contaParaModelo(conta) : null;

  // O resumo também decide o "sem catálogo" e fornece o frescor (MAX/MIN).
  const base = await reader.resumo({ clienteId: cliente.id, contaId }, db);
  if (!base.total) {
    return { disponivel: false, motivo: "Catálogo ainda não sincronizado." };
  }

  const frescor = {
    ultimaSync: dataIsoOuNull(base.ultimaSync),
    sincMaisAntiga: dataIsoOuNull(base.sincMaisAntiga),
  };
  const avisos = [AVISO_FRESCOR];
  let dados;

  if (visao === "resumo") {
    dados = {
      total: base.total,
      ativos: base.ativos,
      pausados: base.pausados,
      encerrados: base.encerrados,
      outros: base.outros,
      full: base.full,
      semSku: base.semSku,
      fotosInsuficientes: base.fotosInsuficientes,
      scoreBaixo: base.scoreBaixo,
    };
  } else if (visao === "estoque_baixo") {
    const r = await reader.estoqueBaixo({ clienteId: cliente.id, contaId, limiar, limite }, db);
    dados = {
      limiar,
      limite,
      totalNoCriterio: r.totalNoCriterio,
      semEstoque: r.semEstoque,
      estoqueDesconhecido: r.estoqueDesconhecido,
      anuncios: r.itens.map(montarItemEstoque),
    };
    avisos.push("vendidosTotal é o total vitalício (sold_quantity), não vendas recentes.");
    if (r.estoqueDesconhecido > 0) {
      avisos.push(
        `${r.estoqueDesconhecido} anúncio(s) ativo(s)/pausado(s) sem estoque conhecido (NULL), contados à parte — não são zero.`
      );
    }
  } else if (visao === "pausados_por_motivo") {
    const r = await reader.pausadosPorMotivo({ clienteId: cliente.id, contaId, exemplos: 2 }, db);
    dados = {
      motivos: r.motivos.map((m) => ({
        subStatus: m.subStatus,
        total: m.total,
        exemplos: m.exemplos.map((e) => ({
          itemId: e.itemId,
          titulo: textoCurto(e.titulo, 80),
        })),
      })),
    };
    avisos.push(
      "Um anúncio pode ter vários motivos no mesmo campo (sub_status separado por vírgula); o agrupamento usa o texto cru."
    );
    if (r.motivos.length >= 15) {
      avisos.push("Mostrando até 15 motivos (os de maior contagem).");
    }
  }

  return {
    visao,
    escopo,
    conta: contaPublica,
    ...dados,
    frescor,
    avisos,
  };
}

module.exports = [
  {
    nome: "anuncios_situacao",
    descricao:
      "Situação dos anúncios do Mercado Livre a partir do catálogo sincronizado (Postgres). "
      + "visao=resumo: contagem por status/saúde; estoque_baixo: anúncios ativos/pausados com estoque <= limiar (NULL contado à parte, nunca zero); "
      + "pausados_por_motivo: pausados agrupados pelo texto de sub_status (top 15, até 2 exemplos). "
      + "Dados do último sync (last_synced_at), não em tempo real; vendidosTotal é o total vitalício.",
    escopo: "cliente",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        cliente: { type: "string", minLength: 1, maxLength: 80, description: "slug do cliente" },
        contaId: { type: "integer", minimum: 1, description: "índice ESTÁVEL da conta MELI (posição por id; pode ter buracos); enviar junto com contaNome" },
        contaNome: { type: "string", minLength: 1, maxLength: 120, description: "nome exibido da conta; enviar sempre junto do contaId (o servidor confere)" },
        visao: {
          type: "string",
          enum: ["resumo", "estoque_baixo", "pausados_por_motivo"],
          description: "visão desejada (obrigatória)",
        },
        limiar: { type: "integer", minimum: 0, maximum: 100, description: "estoque <= limiar (padrão 5)" },
        limite: { type: "integer", minimum: 1, maximum: 25, description: "máximo de anúncios na visão de estoque (padrão 15)" },
      },
      required: ["cliente", "visao"],
    },
    executar,
  },
];
