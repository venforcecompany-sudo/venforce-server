#!/usr/bin/env bash
# server/scripts/central-vendas-validacao-complementar.sh
#
# Validação complementar da Central (doc 12 §12/§13): rebate com quantidade > 1
# e Full (contas 41 e 248) e quem bancou os reembolsos parciais (conta 248).
# Somente leitura: no máximo 43 chamadas ao ML/MP, sempre sem refresh de token,
# nenhuma escrita no banco.
#
# Uso (Shell do venforce-server):  bash scripts/central-vendas-validacao-complementar.sh
#
# Regras de parada (nada segue depois de uma etapa ruim):
#   · código de saída ≠ 0 em qualquer etapa ⇒ PARA, mesmo que a etapa tenha
#     escrito um JSON (o JSON é mostrado como saída da etapa que falhou);
#   · saída vazia ou JSON inválido ⇒ PARA;
#   · "parada" = limite (rate limit), token (autenticação) ou proibido ⇒ PARA.
# Resultados antigos nunca aparecem: cada execução usa uma pasta NOVA
# (mktemp) e só os arquivos desta execução são impressos.
set -u -o pipefail

DIR_SERVER="$(cd "$(dirname "$0")/.." && pwd)"
cd "$DIR_SERVER" || { echo "PARE: pasta server não encontrada"; exit 1; }
[ -n "${DATABASE_URL:-}" ] || { echo "PARE: DATABASE_URL ausente"; exit 1; }
HOST="$(node -e 'console.log(new URL(process.env.DATABASE_URL).hostname)')" || { echo "PARE: DATABASE_URL inválida"; exit 1; }
EXEC_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
SAIDA="$(mktemp -d "${TMPDIR:-/tmp}/cv-validacao-${EXEC_ID}-XXXX")" || { echo "PARE: não foi possível criar a pasta de saída"; exit 1; }
echo "execucao=${EXEC_ID} host=${HOST} pasta=${SAIDA}"

etapa() {
  local nome="$1"; shift
  local out="${SAIDA}/${nome}.json" err="${SAIDA}/${nome}.stderr"
  node "$@" --confirm-host="$HOST" --saida="$out" >/dev/null 2>"$err"
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "PARE: etapa ${nome} terminou com código ${rc}$( [ "$rc" -eq 3 ] && echo ' (parada por limite/token/proibido ou invariante violada)')"
    [ -s "$err" ] && { echo "--- stderr de ${nome} ---"; cat "$err"; }
    [ -s "$out" ] && { echo "--- saída da etapa que falhou (${nome}, execução ${EXEC_ID}) ---"; cat "$out"; }
    return 1
  fi
  [ -s "$out" ] || { echo "PARE: etapa ${nome} sem saída"; [ -s "$err" ] && cat "$err"; return 1; }
  node -e '
    const f = process.argv[1]; let j;
    try { j = JSON.parse(require("fs").readFileSync(f, "utf8")); } catch (e) { console.log("PARE: saída incompleta (JSON inválido) em " + f); process.exit(1); }
    if (j.parada && j.parada !== "orcamento") { console.log("PARE: parada por " + j.parada + " (limite = rate limit; token = autenticação)"); process.exit(1); }
    console.log("ok " + process.argv[2] + " chamadas=" + JSON.stringify(j.chamadas || null) + (j.parada ? " parada=" + j.parada : ""));
  ' "$out" "$nome" || return 1
}

etapa rebate_41 scripts/central-vendas-rebate-validar.js executar --conta=41 \
    --pedidos=2000019522472886,2000019498923580,2000019563033518 --max-chamadas=7 \
  && etapa rebate_248 scripts/central-vendas-rebate-validar.js executar --conta=248 \
    --pedidos=2000019754901732,2000019694936024,2000019769923022,2000019769930308,2000019793296402,2000019794254476 --max-chamadas=14 \
  && etapa reembolso_248 scripts/central-vendas-reembolso-parcial-investigar.js executar --conta=248 \
    --pedidos=2000019492765490,2000019471712402,2000019459368840,2000019467296814 --max-chamadas=22
RC=$?

echo "===== RESULTADOS DA EXECUÇÃO ${EXEC_ID} (cole a partir daqui) ====="
for f in "$SAIDA"/rebate_41.json "$SAIDA"/rebate_248.json "$SAIDA"/reembolso_248.json; do
  [ -s "$f" ] && { echo "--- $(basename "$f") ---"; cat "$f"; }
done
echo "===== FIM ${EXEC_ID} status=$([ "$RC" -eq 0 ] && echo completo || echo interrompido) ====="
exit "$RC"
