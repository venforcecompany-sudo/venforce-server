// server/services/chatIa/readers/coberturaCentral.js
//
// Cobertura POR DIA da Central de Vendas para o Chat de IA. Uma única query de
// leitura resolve a fatia de cada competência; a regra de fonte por dia é
// aplicada em memória (PURA).
//
// Fase 4: este helper é mantido só para LOCALIZAR os trechos/dias reivindicados
// por import — inclusive lacunas históricas de meses parcialmente sincronizados
// e dias oficiais vazios. Quem escolhe o import e monta o payload é sempre a
// seleção canônica do read service (`resolveRangeContext`); nada aqui copia
// payload nem substitui a regra #462.
//
// Diferença deliberada para `selecionarMelhorImportPorCompetencia`
// (centralVendasRepository): lá um published só serve se contém o trecho
// inteiro; aqui vale a interseção (o melhor published cobre o que der) e os
// dias fora dela ficam ao vivo. O repository NÃO é alterado.

const pool = require("../../../config/database");
const { listarContasMeli } = require("../autorizacaoChat");

const DIAS_MS = 24 * 60 * 60 * 1000;
const RE_COMPETENCIA = /^(\d{4})-(0[1-9]|1[0-2])$/;

function pad2(n) {
  return String(n).padStart(2, "0");
}

// AAAA-MM-DD → ms UTC (meio-dia) | null. Valida o calendário de verdade.
function parseDia(valor) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(valor || ""));
  if (!m) return null;
  const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  if (d.getUTCFullYear() !== ano || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) return null;
  return d.getTime();
}

// Coluna DATE do pg chega como Date à meia-noite LOCAL: formatar em local,
// nunca com toISOString, para não deslocar o dia. Strings são só recortadas
// (com validação de calendário).
function dataDia(valor) {
  if (!valor) return null;
  if (valor instanceof Date) {
    if (Number.isNaN(valor.getTime())) return null;
    return `${valor.getFullYear()}-${pad2(valor.getMonth() + 1)}-${pad2(valor.getDate())}`;
  }
  const texto = String(valor).slice(0, 10);
  return parseDia(texto) === null ? null : texto;
}

function toIsoOrNull(valor) {
  if (!valor) return null;
  const d = valor instanceof Date ? valor : new Date(valor);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function horaMs(valor) {
  const iso = toIsoOrNull(valor);
  return iso === null ? 0 : new Date(iso).getTime();
}

function listarDias(de, ate) {
  const a = parseDia(de);
  const b = parseDia(ate);
  if (a === null || b === null || a > b) return [];
  const dias = [];
  for (let t = a; t <= b; t += DIAS_MS) {
    dias.push(new Date(t).toISOString().slice(0, 10));
  }
  return dias;
}

function diasInclusivos(de, ate) {
  const a = parseDia(de);
  const b = parseDia(ate);
  if (a === null || b === null || a > b) return 0;
  return Math.round((b - a) / DIAS_MS) + 1;
}

function monthBounds(competencia) {
  const m = RE_COMPETENCIA.exec(String(competencia || ""));
  if (!m) return null;
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  const ultimo = new Date(ano, mes, 0).getDate();
  return { inicio: `${m[1]}-${m[2]}-01`, fim: `${m[1]}-${m[2]}-${pad2(ultimo)}` };
}

// PURA: rows de `central_vendas_imports` → { "AAAA-MM-DD": { importId, legado,
// publicadoEm } } só com os dias cobertos dentro de [de, ate].
function montarCoberturaPorDia({ de, ate, rows } = {}) {
  const dias = {};
  const inicio = dataDia(de);
  const fim = dataDia(ate);
  if (!inicio || !fim || inicio > fim) return dias;

  const porCompetencia = new Map();
  for (const row of rows || []) {
    if (!row) continue;
    const competencia = String(row.competencia || "").slice(0, 7);
    if (!RE_COMPETENCIA.test(competencia)) continue;
    if (!porCompetencia.has(competencia)) porCompetencia.set(competencia, []);
    porCompetencia.get(competencia).push(row);
  }

  for (const competencia of [...porCompetencia.keys()].sort()) {
    const grupo = porCompetencia.get(competencia);
    const limites = monthBounds(competencia);
    const segDe = inicio > limites.inicio ? inicio : limites.inicio;
    const segAte = fim < limites.fim ? fim : limites.fim;
    if (segDe > segAte) continue;

    // 1) publicado que cobre MAIS dias da fatia; empate: published_at mais
    // recente, depois id maior.
    const publicados = grupo
      .filter((row) => row.publication_status === "published")
      .map((row) => {
        const covDe = dataDia(row.coverage_date_from);
        const covAte = dataDia(row.coverage_date_to);
        if (!covDe || !covAte || covDe > covAte) return null;
        const interDe = segDe > covDe ? segDe : covDe;
        const interAte = segAte < covAte ? segAte : covAte;
        if (interDe > interAte) return null;
        return { row, interDe, interAte, dias: diasInclusivos(interDe, interAte) };
      })
      .filter(Boolean)
      .sort((a, b) => {
        if (b.dias !== a.dias) return b.dias - a.dias;
        const pubA = horaMs(a.row.published_at);
        const pubB = horaMs(b.row.published_at);
        if (pubB !== pubA) return pubB - pubA;
        return Number(b.row.id) - Number(a.row.id);
      });

    if (publicados.length) {
      const escolhido = publicados[0];
      const publicadoEm = toIsoOrNull(escolhido.row.published_at);
      for (const dia of listarDias(escolhido.interDe, escolhido.interAte)) {
        dias[dia] = { importId: Number(escolhido.row.id), legado: false, publicadoEm };
      }
      continue;
    }

    // 2) sem published que intersecta: o legacy mais recente cobre a fatia
    // inteira (planilha antiga, sem cobertura registrada).
    const legados = grupo
      .filter((row) => row.publication_status === "legacy")
      .sort((a, b) => {
        const createdA = horaMs(a.created_at);
        const createdB = horaMs(b.created_at);
        if (createdB !== createdA) return createdB - createdA;
        return Number(b.id) - Number(a.id);
      });

    if (legados.length) {
      const escolhido = legados[0];
      const publicadoEm = toIsoOrNull(escolhido.published_at);
      for (const dia of listarDias(segDe, segAte)) {
        dias[dia] = { importId: Number(escolhido.id), legado: true, publicadoEm };
      }
    }
  }

  return dias;
}

// PURA: dias cobertos → segmentos contíguos que cobrem [de, ate] inteiro.
function segmentarPorFonte({ de, ate, dias } = {}) {
  const inicio = dataDia(de);
  const fim = dataDia(ate);
  if (!inicio || !fim || inicio > fim) return [];
  const cobertos = dias || {};
  const segmentos = [];
  let atual = null;
  for (const dia of listarDias(inicio, fim)) {
    const fonte = Object.prototype.hasOwnProperty.call(cobertos, dia) ? "central" : "ao_vivo";
    if (atual && atual.fonte === fonte) {
      atual.ate = dia;
    } else {
      atual = { fonte, de: dia, ate: dia };
      segmentos.push(atual);
    }
  }
  return segmentos;
}

async function carregarCoberturaCentral({ cliente, conta, de, ate } = {}, deps = {}) {
  const db = deps.db || pool;
  const listarContas = deps.listarContasMeli || listarContasMeli;

  const inicio = dataDia(de);
  const fim = dataDia(ate);
  if (!inicio || !fim || inicio > fim) return { dias: {}, segmentos: [], publicadoEm: null };

  const slug = String((cliente && cliente.slug) || "").trim().toLowerCase();
  const params = [slug, inicio.slice(0, 7), fim.slice(0, 7)];
  const condicoes = [
    "cliente_slug = $1",
    "marketplace = 'meli'",
    "competencia BETWEEN $2 AND $3",
    "publication_status IN ('published', 'legacy')",
  ];

  // Mesma condição de conta da leitura da Central: só libera legado
  // (cliente_conta_id NULL) quando a conta é comprovadamente a única ativa.
  if (conta && conta.id !== null && conta.id !== undefined) {
    const contas = await listarContas(cliente && cliente.id, db);
    const includeLegacy = (contas || []).length <= 1;
    params.push(Number(conta.id));
    condicoes.push(includeLegacy
      ? "(cliente_conta_id = $4 OR cliente_conta_id IS NULL)"
      : "cliente_conta_id = $4");
  } else {
    condicoes.push("cliente_conta_id IS NULL");
  }

  const { rows } = await db.query(
    // Sem payload_json/resumo_json: só as colunas da cobertura.
    `/* chatIa:COBERTURA_CENTRAL */
     SELECT id, competencia, publication_status, coverage_date_from, coverage_date_to, published_at, created_at
       FROM central_vendas_imports
      WHERE ${condicoes.join(" AND ")}`,
    params
  );

  const dias = montarCoberturaPorDia({ de: inicio, ate: fim, rows: rows || [] });
  const segmentos = segmentarPorFonte({ de: inicio, ate: fim, dias });

  let publicadoEm = null;
  for (const info of Object.values(dias)) {
    if (info.publicadoEm && (publicadoEm === null || info.publicadoEm > publicadoEm)) {
      publicadoEm = info.publicadoEm;
    }
  }

  return { dias, segmentos, publicadoEm };
}

module.exports = {
  carregarCoberturaCentral,
  montarCoberturaPorDia,
  segmentarPorFonte,
};
