// Repositório em memória com o MESMO contrato de
// services/shopee/fechamento/fechamentoShopeeApiRepository.js, para os testes
// unitários do serviço. O SQL real é coberto por
// tests/shopeeFechamentoApiPersistencia.postgres.cjs (PostgreSQL local).
const crypto = require("crypto");

function repoShopeeFechamentoMemoria() {
  const extracoes = [];
  const calculos = [];
  const sha = (o) => crypto.createHash("sha256").update(JSON.stringify(o)).digest("hex");
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const meta = (e) => {
    const { snapshot, ...m } = e;
    return { ...m };
  };
  return {
    extracoes,
    calculos,
    async ultimaExtracao(_db, { clienteContaId, competencia }) {
      const l = extracoes.filter((e) => e.clienteContaId === clienteContaId && e.competencia === competencia);
      return l.length ? meta(l[l.length - 1]) : null;
    },
    async gravarExtracao(_db, { clienteContaId, competencia, app, shopId, snapshot }) {
      const e = {
        id: extracoes.length + 1, clienteContaId, competencia, app, shopId: shopId || null,
        extraidoEm: snapshot.extraidoEm || null, integral: true,
        pedidosTotal: (snapshot.pedidos || []).length, pedidosComFinanceiro: (snapshot.pedidos || []).filter((p) => p.escrow).length,
        sha256: sha(snapshot), snapshot: clone(snapshot),
      };
      extracoes.push(e);
      return meta(e);
    },
    async lerExtracao(_db, { id, clienteContaId, competencia }) {
      const e = extracoes.find((x) => x.id === id && x.clienteContaId === clienteContaId && x.competencia === competencia);
      return e ? { meta: meta(e), snapshot: clone(e.snapshot) } : null;
    },
    async gravarCalculo(_db, c) {
      const igual = calculos.find((x) => x.extracaoId === c.extracaoId && x.resultadoSha256 === c.resultadoSha256 && x.versaoCalculo === c.versaoCalculo);
      if (igual) return { id: igual.id, criadoEm: igual.criadoEm, reaproveitado: true };
      const row = { ...clone({ ...c, costRows: c.costRows || null }), id: calculos.length + 1, criadoEm: new Date(0).toISOString() };
      calculos.push(row);
      return { id: row.id, criadoEm: row.criadoEm };
    },
    async lerCalculo(_db, { id, clienteContaId }) {
      const c = calculos.find((x) => x.id === id && x.clienteContaId === clienteContaId);
      return c ? clone(c) : null;
    },
  };
}

module.exports = { repoShopeeFechamentoMemoria };
