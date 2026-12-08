#!/usr/bin/env bash
# Aplica a política de paths por módulo no gateway.env do Droplet. Rodar com sudo.
#
#   sudo bash apply-path-policy.sh aplicar     # backup → edita → restart → /health (falhou = restaura sozinho)
#   sudo bash apply-path-policy.sh mostrar     # imprime as linhas de política/paths atuais
#   sudo bash apply-path-policy.sh reverter <backup>
#
# - Preserva todas as entradas já existentes de SHOPEE_ALLOWED_PATHS e só acrescenta as que faltam
#   (POSTs do ShopFlashSale usados pela tela do PR #467).
# - Grava SHOPEE_PATH_POLICY/SHOPEE_ALLOWED_MODULES/SHOPEE_POST_MODULES/SHOPEE_DENIED_PATHS
#   substituindo valores anteriores dessas 4 chaves (idempotente).
# - Não toca em segredo, origem, porta nem em nenhuma outra chave.
set -euo pipefail

ENV_FILE="/etc/shopee-gateway/gateway.env"
HEALTH="http://127.0.0.1:8787/health"
[ "$(id -u)" -eq 0 ] || { echo "rode com sudo"; exit 1; }
[ -f "${ENV_FILE}" ] || { echo "não achei ${ENV_FILE}"; exit 1; }

POLICY="v2"
MODULES="shop,order,payment,logistics,product,returns,shop_flash_sale"
POST_MODULES=""
DENIED=""
EXTRA_PATHS=(
  /api/v2/shop_flash_sale/create_shop_flash_sale
  /api/v2/shop_flash_sale/add_shop_flash_sale_items
  /api/v2/shop_flash_sale/update_shop_flash_sale
  /api/v2/shop_flash_sale/update_shop_flash_sale_items
  /api/v2/shop_flash_sale/delete_shop_flash_sale
  /api/v2/shop_flash_sale/delete_shop_flash_sale_items
)

health_ok() {
  for _ in $(seq 1 15); do
    if curl -fsS --max-time 2 "${HEALTH}" | grep -q '"ok":true'; then return 0; fi
    sleep 1
  done
  return 1
}

mostrar() {
  grep -E '^(SHOPEE_ALLOWED_PATHS|SHOPEE_PATH_POLICY|SHOPEE_ALLOWED_MODULES|SHOPEE_POST_MODULES|SHOPEE_DENIED_PATHS)=' "${ENV_FILE}" || true
}

restaurar() {
  cp -a "$1" "${ENV_FILE}"
  systemctl restart shopee-gateway
  if health_ok; then echo "restaurado de $1; /health ok"; else echo "ATENÇÃO: restaurado de $1 mas /health falhou"; exit 1; fi
}

case "${1:-}" in
  mostrar)
    mostrar
    ;;
  reverter)
    restaurar "${2:?caminho do backup}"
    ;;
  aplicar)
    BACKUP="${ENV_FILE}.bak-$(date +%Y%m%d%H%M%S)"
    cp -a "${ENV_FILE}" "${BACKUP}"
    echo "backup: ${BACKUP}"

    atual="$(grep -E '^SHOPEE_ALLOWED_PATHS=' "${ENV_FILE}" | tail -n1 | cut -d= -f2- || true)"
    novos="${atual}"
    for p in "${EXTRA_PATHS[@]}"; do
      case ",${novos}," in
        *",${p},"*) ;;
        *) novos="${novos:+${novos},}${p}" ;;
      esac
    done

    tmp="$(mktemp "${ENV_FILE}.tmp.XXXXXX")"
    grep -vE '^(SHOPEE_ALLOWED_PATHS|SHOPEE_PATH_POLICY|SHOPEE_ALLOWED_MODULES|SHOPEE_POST_MODULES|SHOPEE_DENIED_PATHS)=' "${ENV_FILE}" > "${tmp}" || true
    {
      echo "SHOPEE_ALLOWED_PATHS=${novos}"
      echo "SHOPEE_PATH_POLICY=${POLICY}"
      echo "SHOPEE_ALLOWED_MODULES=${MODULES}"
      echo "SHOPEE_POST_MODULES=${POST_MODULES}"
      echo "SHOPEE_DENIED_PATHS=${DENIED}"
    } >> "${tmp}"
    chown --reference="${ENV_FILE}" "${tmp}"
    chmod --reference="${ENV_FILE}" "${tmp}"
    mv -f "${tmp}" "${ENV_FILE}"

    # Toda entrada antiga continua presente.
    IFS=',' read -r -a antigos <<< "${atual}"
    for p in "${antigos[@]}"; do
      [ -z "${p}" ] && continue
      case ",${novos}," in *",${p},"*) ;; *) echo "entrada perdida: ${p}; restaurando"; restaurar "${BACKUP}"; exit 1 ;; esac
    done

    systemctl restart shopee-gateway
    if health_ok; then
      echo "política aplicada; /health ok"
      mostrar
      journalctl -u shopee-gateway -n 5 --no-pager | grep -E 'listening|path_policy' || true
    else
      echo "/health falhou após aplicar; restaurando backup"
      restaurar "${BACKUP}"
      exit 1
    fi
    ;;
  *)
    echo "uso: $0 aplicar | mostrar | reverter <backup>"; exit 2
    ;;
esac
