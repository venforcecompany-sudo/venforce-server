// Cupons — resolução da Conta de cliente usada por todas as rotas de cupons.
//
// Contrato: devolve a conta já validada (existe, conta ativa, cliente ativo)
// no shape { id, clienteId, clienteSlug, marketplace, externalAccountId }.
// NÃO consulta carteira (ADENDO D2: cupons valem para admin/user/membro em
// qualquer carteira — decisão do Vitor). A validação de marketplace, grant e
// (Shopee) loja atual é dos serviços por marketplace.
//
// Zero SQL de escrita: único SELECT parametrizado. O `db` default é
// preguiçoso (só resolve o pool na 1ª chamada válida).
const { CuponsError } = require("./cuponsModelo");

const SQL_CONTA = `SELECT cc.id, cc.cliente_id, cc.marketplace, cc.ativo, cc.external_account_id,
                          c.slug AS cliente_slug, c.ativo AS cliente_ativo
                     FROM cliente_contas cc
                     JOIN clientes c ON c.id = cc.cliente_id
                    WHERE cc.id = $1`;

// Id da conta: number ou string só de dígitos, vira number; exige safe int > 0.
function idContaValido(valor) {
  let numero = null;
  if (typeof valor === "number") numero = valor;
  else if (typeof valor === "string" && /^[0-9]+$/.test(valor)) numero = Number(valor);
  return numero !== null && Number.isSafeInteger(numero) && numero > 0 ? numero : null;
}

function textoOuNull(valor) {
  if (valor === null || valor === undefined) return null;
  const texto = String(valor).trim();
  return texto ? texto : null;
}

function createCuponsConta({ db } = {}) {
  let _db = db;
  const obterDb = () => {
    if (_db === undefined) _db = require("../../config/database");
    return _db;
  };

  async function resolverConta(clienteContaId) {
    const id = idContaValido(clienteContaId);
    if (!id) throw new CuponsError("PARAMETRO_INVALIDO", { campo: "clienteContaId" });

    const resultado = await obterDb().query(SQL_CONTA, [id]);
    const linha = resultado && Array.isArray(resultado.rows) ? resultado.rows[0] : null;
    if (!linha) throw new CuponsError("CONTA_NAO_ENCONTRADA");
    if (linha.ativo === false) throw new CuponsError("CONTA_INATIVA");
    if (linha.cliente_ativo === false) throw new CuponsError("CLIENTE_INATIVO");

    return {
      id: Number(linha.id),
      clienteId: Number(linha.cliente_id),
      clienteSlug: linha.cliente_slug === null || linha.cliente_slug === undefined
        ? null
        : String(linha.cliente_slug),
      marketplace: linha.marketplace,
      externalAccountId: textoOuNull(linha.external_account_id),
    };
  }

  return { resolverConta };
}

const cuponsConta = createCuponsConta();

module.exports = { createCuponsConta, cuponsConta, SQL_CONTA };
