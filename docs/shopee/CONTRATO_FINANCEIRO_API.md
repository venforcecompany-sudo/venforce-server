# Contrato financeiro — Fechamento Shopee via API

Fechamento mensal de uma **Conta Shopee** sem planilha de vendas. Os dados vêm da
Shopee Open Platform v2 (LIVE, pelo gateway de IPv4 fixo) e o custo vem da base
vinculada da Conta. O fechamento por planilha (Order.all) **não foi alterado**.

Código em `server/services/shopee/fechamento/`:

| Arquivo | Papel |
|---|---|
| `shopeeShopApi.js` | chamadas shop-level assinadas, só LIVE + gateway, retry só em limite/5xx/timeout |
| `shopeeShopToken.js` | lê e decifra o access_token do `shopee_grants` (só leitura, não renova) |
| `extracaoFinanceiraShopee.js` | **extração**: snapshot JSON cru, sem fórmula |
| `calculoFinanceiroShopee.js` | **cálculo** puro sobre o snapshot (sem rede, sem banco) |
| `exportarExcelShopee.js` | Excel (Painel, Detalhamento, Pedidos, Pendências, Sem_custo, Auditoria, Contrato) |
| `fechamentoShopeeApiService.js` | orquestra contexto → base → extração → cálculo → Excel |

## 1. Fontes e status de verificação

Status: **E** = só documentação, ainda sem chamada real; **R** = provado com a API real.
Nenhum endpoint de pedido ou pagamento foi chamado com credencial real até 07/12/2026.
As credenciais LIVE ficam só no Render. Ver `STATUS_MVP.md`.

A página oficial (open.shopee.com) recusou o acesso automatizado. Os contratos abaixo
vêm de um espelho da referência oficial (kgcang.com, snapshot set/2026) e do SDK
`congminh1254/shopee-sdk` v2.16.

| Endpoint | Método | Parâmetros usados | Limites | Permissão (tipo de app) | Status |
|---|---|---|---|---|---|
| `/api/v2/order/get_order_list` | GET | `time_range_field=create_time`, `time_from`, `time_to`, `page_size=100`, `cursor`, `response_optional_fields=order_status` | janela ≤ **15 dias**; page_size 1–100; paginação por `next_cursor` | ERP, Seller In House, Order Management, Customer Service… | E |
| `/api/v2/order/get_order_detail` | GET | `order_sn_list` (**string separada por vírgula**, 1–50), `response_optional_fields=item_list,pay_time,total_amount,…` | 50 pedidos por chamada | ERP, Seller In House, Order Mgmt, **Accounting And Finance**… | E |
| `/api/v2/payment/get_escrow_detail_batch` | **POST** (SDK) × GET (espelho) | body `{order_sn_list: [...]}` (até 50; usamos 20, o recomendado) | — | ERP, Seller In House, **Accounting And Finance** (sem Customer Service) | E (divergência de método) |
| `/api/v2/payment/get_escrow_detail` | GET | `order_sn` | 1 pedido | ERP, Seller In House, Accounting And Finance, Customer Service… | E |
| `/api/v2/payment/get_escrow_list` | GET | `release_time_from`, `release_time_to`, `page_size=100`, `page_no` | sem máximo documentado; usamos janelas de 15 dias | ERP, Seller In House, Accounting And Finance | E (unidade de `payout_amount` ambígua na doc) |
| `/api/v2/payment/get_income_detail` | GET | — | Released: janela ≤ 14 dias | ERP, Seller In House, Accounting And Finance | **não usado** no MVP |
| `generate_income_report` / `get_income_report` | GET | — | assíncrono (gera arquivo) | Accounting And Finance | **não usado** no MVP |

Assinatura shop-level: `sign = HMAC-SHA256(partner_key, partner_id + path + timestamp + access_token + shop_id)`.
A query leva `partner_id, timestamp, access_token, shop_id, sign`. O timestamp vale cerca de 5 minutos.

**Risco principal de permissão.** O único app LIVE configurado é o `marketing`
(`APPS = ["marketing"]`). Os endpoints de **payment** exigem um app do tipo ERP, Seller In
House System ou Accounting And Finance. Se o app `marketing` não tiver essa permissão, a
extração falha com `SHOPEE_API_SEM_PERMISSAO` (`error_auth` ou `error_api_permission`).
Nesse caso é preciso criar ou habilitar um app com a permissão certa no Open Platform
Console e autorizar as lojas de novo nele. Isso **não** é contornável no código.

**Income Report fora do MVP.** O `generate_income_report` é assíncrono e o contrato de
download (`get_income_report`) não foi confirmado. O `get_escrow_list` já prova a
liberação por pedido. O Income Report fica como fonte de conciliação de um passo futuro.

## 2. Período (`periodoShopee.js`)

Todo período é recortado por `create_time`, em America/Sao_Paulo (UTC−3). O limite operacional é de 93 dias por extração.

| Entrada | Recorte |
|---|---|
| `periodo=YYYY-MM` | mês civil completo; no mês em curso vai só **até ontem** (`parcial: true`) |
| `periodo=ultimos30` (`ultimosN`) | N dias **completos** terminando ontem; hoje fica de fora porque ainda está mudando |
| `de=YYYY-MM-DD&ate=YYYY-MM-DD` | intervalo inclusivo, com `ate` ≤ ontem |

A listagem é feita em janelas contíguas de no máximo 15 dias. As liberações (`get_escrow_list`)
são consultadas do início do período até agora, no máximo até o fim + 90 dias, porque o repasse
de pedidos do período cai depois dele.

## 3. Classificação do pedido (`order_status`)

| Status Shopee | Classe | Na receita? |
|---|---|---|
| COMPLETED | completed | sim |
| TO_CONFIRM_RECEIVE | delivered | sim |
| SHIPPED | shipped | sim (líquido **previsto**) |
| READY_TO_SHIP, PROCESSED, RETRY_SHIP, INVOICE_PENDING | intermediate | sim (líquido **previsto**) |
| UNPAID, PENDING | unpaid | não |
| CANCELLED, IN_CANCEL | cancelledConfirmed | não |
| TO_RETURN | returnOrRefund | não (pendência se ainda houver escrow) |
| qualquer status, com `return_order_sn_list` e escrow = 0 | returnOrRefund (devolução total) | não |
| com `return_order_sn_list` e escrow > 0 | devolução parcial | sim, com pendência `DEVOLUCAO_PARCIAL` |

Pedido fora da receita vai para a aba **Auditoria** com o valor completo.

## 4. Fórmulas

Por **linha** (`order_income.items[]`):

- **Receita bruta** = `items[].discounted_price`. É o subtotal da linha depois do desconto do
  vendedor, o mesmo que o "Subtotal do produto" do Order.all. A soma é conferida contra
  `order_income.order_discounted_price` e, se divergir, gera a pendência `RECEITA_BRUTA_DIVERGENTE`.
- **CMV** = custo da base × `quantity_purchased`. O resolvedor é o mesmo do fechamento por
  planilha (`resolveShopeeLineCost`): o `model_id` é **autoritativo** (se a base não tiver
  esse model, a linha não cai no item pai nem no SKU). Com `model_id = 0` (anúncio sem
  variação), o match é pelo `item_id`.
- **Imposto** = % de imposto da base × receita bruta da linha. É a regra do motor por planilha.
- **Líquido da linha** = líquido do pedido rateado pela receita bruta (`allocateByRevenue`).
- **LC** = líquido da linha − CMV − imposto. **MC** = LC ÷ receita bruta da linha.

Por **pedido**, o líquido é o valor que a Shopee calcula para o vendedor:

| Evidência | Origem | Quando |
|---|---|---|
| `liquidado` | `payout_amount` do `get_escrow_list` | o pedido tem liberação no período consultado |
| `previsto` | `escrow_amount_after_adjustment` (ou `escrow_amount` se não vier) | ainda não liberado: **não é repasse definitivo**, porque o escrow muda até a conclusão |
| `ausente` | — | sem escrow detail: receita, líquido e LC ficam **fora**, com pendência bloqueante |

O `get_escrow_list` é consultado do início da competência até agora, no máximo até o fim
da competência + 90 dias.

**Resumo**: `contributionProfitTotal` = Σ LC das linhas calculáveis;
`contributionMarginCalculated` = LC ÷ receita com custo;
`finalResult` = LC − ADS − Venforce − Afiliados(manual) − FULL. Sem ADS informado, `finalResult`,
a margem final e o TACoS ficam **null** (pendência `ADS_NAO_INFORMADO`): falta de ADS não é gasto zero.

Quatro grandezas diferentes: **repasse previsto** (`repassePrevistoTotal`, escrow não liberado);
**repasse liquidado** (`repasseLiquidadoTotal`, payout liberado); **resultado calculado**
(`statusResultado: "calculado"`, que é o que o motor faz); **resultado conciliado** (só depois de
conferir pedido a pedido com a Renda oficial; `conciliacaoRendaOficial` começa `"pendente"`).
As chaves do `summary` seguem o fechamento por planilha (`grossRevenueTotal`,
`paidRevenueTotal`, `revenueWithCost`, …), com `calculationMode: "real_financial_api"`.

Confiança do líquido (`netRevenueConfidence`), um eixo separado do custo:
`nao_conciliada` se houver qualquer pedido ausente; senão `prevista` se houver qualquer
previsto; senão `comprovada`.

## 5. Regras contra dupla contagem

1. **Taxas não são deduzidas de novo.** O escrow já desconta comissão e serviço (no BR,
   `net_commission_fee`/`net_service_fee`, já líquidos do rebate de ação comercial),
   transação, cupom do vendedor, cashback de moedas do vendedor, frete
   (`actual_shipping_fee − buyer_paid_shipping_fee − shopee_shipping_rebate`), frete
   reverso, comissão de afiliados (AMS), reembolso de devolução e ajustes do pedido. Esses
   componentes aparecem na aba **Pedidos** e no `summary` (`marketplaceFeesTotal`,
   `shippingActualTotal`, `amsCommissionTotal`) **só como evidência**.
2. **Rebates não são somados.** `shopee_discount`, `voucher_from_shopee`, `coins` e `pix_discount`
   são bancados pela Shopee e já estão refletidos no escrow.
3. **Afiliados.** Se o período tem comissão AMS no escrow, o campo manual "Afiliados" **não
   é abatido** (pendência `AFILIADOS_JA_NO_ESCROW`). No fechamento por planilha esse campo
   existe porque o Order.all não traz a comissão de afiliados.
4. **Ajustes.** Usa-se `escrow_amount_after_adjustment`. Quando `escrow + total_adjustment_amount`
   diverge dele, a pendência é `AJUSTES_INCONSISTENTES`.

## 6. Ausente ≠ zero

- `money()` devolve `null` para campo ausente, vazio ou não numérico. Nunca devolve 0.
- Pedido sem escrow: `ESCROW_AUSENTE` (bloqueante). Não gera linha com zero.
- Linha sem custo: `CMV = null`, `LC = null`. A receita fica em "sem custo" (`CUSTO_AUSENTE`) e nunca entra como custo zero.
- Item sem `quantity_purchased`: `QUANTIDADE_AUSENTE` (bloqueante).
- Sem base de custos utilizável: `BASE_NAO_RESOLVIDA` (bloqueante). Receita e líquido aparecem, e todo LC fica nulo.
- `get_escrow_list` indisponível: `LIBERACOES_INDISPONIVEIS`. Tudo fica **previsto**, nada vira liquidado.
- `payout_amount` cerca de 100× o escrow: `REPASSE_UNIDADE_SUSPEITA`. Usa-se o escrow como **previsto** e o valor não é convertido por suposição.
- Repasse diferente do escrow: `REPASSE_DIVERGENTE`. Vale o repasse, porque é o definitivo.
- Falha de extração por pedido: `EXTRACAO_*` (bloqueante).
- Snapshot de sonda: `SNAPSHOT_AMOSTRA` (bloqueante).
- Pedido em moeda diferente de BRL: `MOEDA_NAO_BRL` (bloqueante). O pedido não é somado.

## 7. Endpoints HTTP (VenForce)

Mesmas travas do fechamento ML pela API: `authMiddleware`, `requireAutomacoesAccess`,
`requireClienteNaCarteira("cliente")`.

Durante a homologação, as rotas são **admin-only** e as Contas ficam restritas por
`SHOPEE_FECHAMENTO_API_CONTAS` (`"236"`, `"236,240"` ou `"*"`). Sem a variável, nenhuma Conta
roda (`FECHAMENTO_API_FORA_DO_PILOTO`), e a restrição vale também para a CLI.

- `GET /financeiro/:cliente/shopee/fechamento-api/status?conta=<id>&periodo=…|de=&ate=`:
  mostra app configurado (e o que falta), grant (status/vencido), base vinculada e `pronto`.
  Não chama a Shopee.
- `POST /financeiro/:cliente/shopee/fechamento-api[?formato=json|xlsx|snapshot]`: recebe
  `{ clienteContaId, periodo | de+ate, ads?, venforce?, affiliates?, fullCost?, amostra? }`.
  `formato=xlsx` devolve o Excel como download autenticado. `formato=snapshot` devolve o snapshot
  JSON sanitizado, recalculável offline. Nada fica no disco efêmero do Render e não há link
  público. Há uma extração por Conta por vez (`EXTRACAO_EM_ANDAMENTO`, 409). Extrai, calcula e
  devolve `summary`, `detailedRows`, `orderRows`, `auditRows`, `pendencias`, `unmatchedCosts`
  e `excelBase64`. **Não grava nada.** Não aceita snapshot do cliente, porque os números
  saem só da Shopee.

Erros: `CONTA_OBRIGATORIA` 400, `FECHAMENTO_API_SO_SHOPEE` 400, `AJUSTE_INVALIDO` 400,
`CONTA_NAO_PERTENCE_AO_CLIENTE` 403, `CONTA_INATIVA` 409,
`SHOPEE_API_NAO_CONFIGURADO` 503, `SHOPEE_API_TOKEN_INVALIDO` 409 (grant ausente, inativo
ou vencido: rodar `POST /shopee/live/refresh`), `SHOPEE_API_SEM_PERMISSAO` 403,
`SHOPEE_API_PATH_FORA_DA_ALLOWLIST` 503, `SHOPEE_API_LIMITE` 429, `SHOPEE_API_TIMEOUT` 504,
`SHOPEE_API_5XX`/`SHOPEE_API_GATEWAY` 502.

## 8. Gateway: allowlist necessária

No env da VPS, `SHOPEE_ALLOWED_PATHS` precisa incluir, além dos paths de auth:

```
/api/v2/order/get_order_list
/api/v2/order/get_order_detail
/api/v2/payment/get_escrow_detail
/api/v2/payment/get_escrow_detail_batch
/api/v2/payment/get_escrow_list
```

`MAX_RESPONSE_BYTES` (padrão 1 MiB) cabe 20 escrows por lote. Se aparecer
`RESPONSE_TOO_LARGE`, reduza o `ESCROW_LOTE`.

## 9. Snapshot, durabilidade e retomada

- O snapshot (`shopee-fechamento-api/v2`) leva conta, **app** (`erp`), período (`chave`, `de`, `ate`,
  `inicio`, `fimExclusivo`), `extraidoEm` e `cobertura`. A cobertura traz pedidos listados, no
  snapshot, com detalhe, com escrow e reaproveitados, os pedidos com erro, a disponibilidade das
  liberações e as chamadas/falhas da API. Também leva `erros[]` e `avisos[]`. O resultado leva
  `versaoCalculo`.
- **Sanitização:** antes de guardar, saem `buyer_user_name`, `buyer_username`, `buyer_user_id`,
  `recipient_address`, `buyer_cpf_id`, `message_to_seller`, `note`, `invoice_data` e os dados de
  dropshipper. Token, assinatura e credenciais nunca entram, porque o snapshot só recebe as
  respostas.
- **Durabilidade:** o filesystem do Render é efêmero. O mecanismo mínimo seguro é baixar o Excel
  e o snapshot pela rota autenticada (`formato=xlsx|snapshot`) para a máquina do operador. Os
  arquivos que a CLI grava em `--saida` só servem para diagnóstico na sessão do Shell e se perdem
  no restart. Não há persistência em banco nesta etapa.
- **Recalcular sem a Shopee:** `node scripts/shopeeFechamentoApi.js --snapshot snap.json --custos base.xlsx [--ads …]`.
- **Retomar:** `--retomar snap.json` reaproveita os pedidos que já têm detalhe e escrow (mesmo
  período, Conta e app) e só busca os incompletos. A listagem e as liberações são sempre
  consultadas de novo.
- **Rate limit e timeout:** até 3 tentativas com espera de 1 s e 2 s, só em `error_rate_limit`/`error_limit`, 5xx e timeout. Permissão, token e allowlist são fatais. A falha de um pedido fica registrada nele (pendência bloqueante) e não vira zero.
