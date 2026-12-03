// server/services/centralVendas/live/centralVendasLiveLeitura.js
//
// Leitura combinada: imports oficiais + pedidos LIVE, sem dupla contagem.
//
// Regras (por pedido_id, dentro da conta e do período pedido):
//   1. pedido no snapshot oficial ⇒ o OFICIAL conta. Se a LIVE tem uma versão
//      mais nova que o import ainda não incorporou (cancelamento, reembolso,
//      mediação depois do noturno), ela aparece como `alteracaoRecente` no
//      pedido — os valores financeiros publicados NÃO mudam em silêncio;
//   2. pedido fora do oficial e ainda não incorporado ⇒ entra como pedido
//      LIVE (camada "live", resultado provisório), pelas MESMAS regras:
//      as linhas viram pedido/itens/componentes do motor e passam por
//      buildPedidoContrato/buildPayloadFromRange como qualquer outro pedido;
//   3. pedido incorporado (um import publicado leu esta versão) e fora deste
//      snapshot ⇒ não entra (está em outro recorte oficial).
// Pedidos LIVE usam rowId NEGATIVO (−id da linha LIVE): nunca colide com
// central_vendas_pedidos.id, e o detalhe sabe onde buscar.

const repo = require("./centralVendasLiveRepository");
const { classificarComponenteFinanceiro } = require("../centralVendasComponenteLedger");

const rowValue = (row, camel, snake) => (row == null ? null : row[camel] !== undefined ? row[camel] : row[snake]);

function linhasDoSnapshot(live) {
  const motor = typeof live.motor === "string" ? JSON.parse(live.motor) : live.motor || {};
  const rowId = -Number(live.id);
  const pedido = motor.pedido || {};
  const payload = {
    ...pedido,
    camada: "live",
    liveAtualizadoEm: live.atualizado_em ? new Date(live.atualizado_em).toISOString() : null,
  };
  return {
    pedido: { ...pedido, id: rowId, payload, import_id: null },
    itens: (motor.itens || []).map((it, i) => ({ ...it, id: `${rowId}:${i}`, pedidoRowId: rowId })),
    componentes: (motor.componentes || []).map((c, i) => ({
      ...c,
      id: null,
      ordem: i,
      pedidoRowId: rowId,
      ...classificarComponenteFinanceiro({ tipo: c.tipo, itemId: c.itemId || null }),
    })),
  };
}

// Devolve { snapshot, live } — `snapshot` NOVO (o original nunca é mutado).
async function sobreporSnapshot(db, { snapshot, clienteContaId, dateFrom, dateTo }) {
  if (clienteContaId == null) return { snapshot, live: null };
  const rows = await repo.lerParaLeitura(db, { clienteContaId, dateFrom, dateTo });
  if (rows === null) return { snapshot, live: { disponivel: false, motivo: "tabelas_ausentes" } };

  const oficiais = new Set((snapshot?.pedidos || []).map((p) => String(rowValue(p, "pedidoId", "pedido_id"))));
  const novos = { pedidos: [], itens: [], componentes: [] };
  const alteracoes = new Map();
  let incorporadosForaDoRecorte = 0;
  for (const r of rows) {
    const id = String(r.pedido_id);
    if (oficiais.has(id)) {
      if (r.incorporado_import_id == null) {
        alteracoes.set(id, {
          status: r.status || null,
          qualidade: r.qualidade,
          atualizadoEm: r.atualizado_em ? new Date(r.atualizado_em).toISOString() : null,
          mlAtualizadoEm: r.ml_atualizado_em ? new Date(r.ml_atualizado_em).toISOString() : null,
        });
      }
      continue;
    }
    if (r.incorporado_import_id != null) { incorporadosForaDoRecorte += 1; continue; }
    const l = linhasDoSnapshot(r);
    novos.pedidos.push(l.pedido);
    novos.itens.push(...l.itens);
    novos.componentes.push(...l.componentes);
  }

  const estado = await repo.ultimaAtualizacao(db, { clienteContaId }).catch(() => null);
  const live = {
    disponivel: true,
    pedidosLive: novos.pedidos.length,
    alteracoesRecentes: alteracoes.size,
    incorporadosForaDoRecorte,
    ultimaAtualizacao: estado?.ultima_varredura_em ? new Date(estado.ultima_varredura_em).toISOString() : null,
    ultimoPedidoEm: estado?.ultimo_pedido_em ? new Date(estado.ultimo_pedido_em).toISOString() : null,
    coberturaIncompleta: estado?.cobertura_incompleta === true,
  };
  if (!novos.pedidos.length && !alteracoes.size) return { snapshot, live, alteracoes };

  const base = snapshot || { importacao: null, imports: [], pedidos: [], itens: [], componentes: [] };
  return {
    snapshot: {
      ...base,
      pedidos: [...(base.pedidos || []), ...novos.pedidos],
      itens: [...(base.itens || []), ...novos.itens],
      componentes: [...(base.componentes || []), ...novos.componentes],
    },
    live,
    alteracoes,
  };
}

// Marca, no payload já montado, o que é LIVE e o que mudou depois do oficial.
// Não altera nenhum número: só acrescenta campos.
function anotarPayload(payload, { live, alteracoes }) {
  if (!payload || !live) return payload;
  for (const p of payload.pedidos || []) {
    if (Number(p.rowId) < 0) {
      p.camada = "live";
      p.provisorio = true;
      p.resultadoStatusLive = p.resultado === null || p.resultado === undefined ? "incompleto" : "provisorio";
    } else {
      p.camada = "oficial";
      const a = alteracoes && alteracoes.get(String(p.pedidoId));
      if (a) p.alteracaoRecente = a;
    }
  }
  payload.live = live;
  return payload;
}

module.exports = { sobreporSnapshot, anotarPayload, linhasDoSnapshot };
