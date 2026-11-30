#!/usr/bin/env bash
# server/scripts/central-vendas-intervencao-shell.sh
#
# A ÚNICA intervenção manual da Central que depende do Shell do venforce-server
# (o Claude Code não tem acesso ao Shell do Render):
#   1. P7 — migration ADITIVA dos componentes compactos, só se as condições
#      forem satisfeitas (conferidas no banco pelo central-vendas-p7-aplicar.js:
#      reuso nas 3 contas piloto, paridade C1, tabelas ausentes/vazias) e com o
#      backup confirmado por quem executa (BACKUP_CONFIRMADO=sim);
#   2. validação complementar (rebate q>1/Full e reembolso parcial; ≤ 43
#      chamadas, sem refresh de token, sem escrita no banco).
# As duas etapas são independentes: a falha de uma não impede a outra.
#
#   uso:  BACKUP_CONFIRMADO=sim bash scripts/central-vendas-intervencao-shell.sh
set -u -o pipefail
cd "$(dirname "$0")/.." || { echo "PARE: pasta server não encontrada"; exit 1; }

echo "===== 1/2 P7: migration dos componentes compactos ====="
node scripts/central-vendas-p7-aplicar.js
P7=$?
case "$P7" in
  0) echo "P7: aplicada (ou já aplicada e vazia)";;
  2) echo "P7: NÃO aplicada — condição não satisfeita (motivos acima). Nada foi alterado.";;
  *) echo "P7: ERRO (código $P7). Nada foi apagado; a migration é transacional.";;
esac

echo "===== 2/2 validação complementar ====="
bash scripts/central-vendas-validacao-complementar.sh
VC=$?

echo "===== RESUMO p7=${P7} validacao=${VC} (0 = ok) ====="
[ "$P7" -eq 0 ] && [ "$VC" -eq 0 ]
