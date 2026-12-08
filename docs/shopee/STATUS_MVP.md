# Status — MVP Fechamento Shopee via API

Branch `feat/shopee-fechamento-financeiro-api` (worktree exclusiva), a partir da main `f1bedda7`.
Sem commit, push, merge, deploy ou escrita em produção. Contrato: [`CONTRATO_FINANCEIRO_API.md`](./CONTRATO_FINANCEIRO_API.md).

## Atualização 07/12/2026

### Feito

- [x] Contratos de Orders, Escrow Detail, Escrow Detail Batch, Escrow List e Income
      (detail/report) levantados no espelho da referência oficial e no SDK. O site
      open.shopee.com recusou o acesso automatizado.
- [x] Cliente shop-level assinado (`shopeeShopApi.js`). Reaproveita a config LIVE
      (`readLiveConfig`), o gateway (`shopeeGatewayClient`) e a cifra dos grants. Só LIVE e só
      gateway. Retry apenas em limite de taxa, 5xx e timeout.
- [x] Leitura do access_token do grant da Conta (`shopeeShopToken.js`). Só leitura: não renova,
      não roda DDL. Token vencido gera erro que manda rodar o refresh existente.
- [x] Extração (`extracaoFinanceiraShopee.js`). Monta o snapshot JSON cru: lista em janelas de
      15 dias com cursor, detalhe em lotes de 50, escrow em batch POST de 20 com fallback
      individual e liberações via `get_escrow_list`. Falha de um pedido vira erro registrado,
      nunca escrow zerado. Token, config e allowlist são fatais.
- [x] Cálculo puro (`calculoFinanceiroShopee.js`), separado da extração. O mesmo snapshot é
      recalculável offline. Reaproveita `resolveShopeeLineCost`, `describeShopeeCostGap`,
      `buildShopeeCostMap`, `allocateByRevenue`, `buildCoverage` e as razões de margem do motor
      por planilha.
- [x] Base de custos pelo mesmo caminho do fechamento Shopee por planilha com base vinculada
      (`buildCostRowsFromBase` → `buildShopeeCostMap`).
- [x] Excel (`exportarExcelShopee.js`) com as abas Painel, Detalhamento, Pedidos (componentes
      do escrow), Pendências, Sem_custo, Auditoria e Contrato.
- [x] HTTP: `GET /financeiro/:cliente/shopee/fechamento-api/status` e
      `POST /financeiro/:cliente/shopee/fechamento-api`. Rota nova; a única alteração em
      `server/index.js` são 2 linhas para montá-la.
- [x] CLI `server/scripts/shopeeFechamentoApi.js` com três modos: fechamento real, `--sonda`
      (amostra que imprime só nomes e tipos de campo) e `--snapshot` (recálculo offline, sem
      banco nem Shopee).
- [x] Testes em `server/tests/shopeeFechamentoApi.test.js` (62 verificações). Cobrem assinatura,
      janelas, cursor, fallback do batch, pedido não encontrado, token fatal, retry, allowlist,
      ausente ≠ zero, taxas sem dupla dedução, afiliados AMS, devoluções total e parcial,
      payout em centavos, conta não Shopee, ajuste ambíguo, snapshot incompatível e falta de base.
- [x] Suíte completa: 462 arquivos e 4 falhas. As 4 já falhavam na main e não tocam Shopee:
      basesTiktok, designStudioWorkspace, meliAnunciosOrdenacaoGlobal e mlTokenService.

### Não alterado (por escopo)

Seller, Mercado Livre (`fechamentoViaApiService`, `financeiroVisaoRoutes`), motor Shopee por
planilha (`shopeeOrderAllService` e `shopeePerformanceService`, só importados), OAuth, refresh e
grants (só leitura).

### Pendente: depende de credencial ou ação real (ordem sugerida)

1. **Permissão do app.** Confirmar se o app LIVE `marketing` tem acesso aos endpoints `payment`
   (é preciso o tipo ERP, Seller In House ou Accounting And Finance). Sem isso:
   `SHOPEE_API_SEM_PERMISSAO`, e será preciso outro app e uma nova autorização das lojas.
2. **Allowlist do gateway.** Incluir os 5 paths da §8 do contrato em `SHOPEE_ALLOWED_PATHS` na
   VPS. Isso é alteração de ambiente em produção e precisa da autorização do usuário.
3. **Deploy** da branch, que ainda não tem PR.
4. **Sonda**, no Shell do Render, numa Conta com grant ativo:
   `node scripts/shopeeFechamentoApi.js --sonda --cliente <slug> --conta <id> --periodo 2026-11 --amostra 5`
   Ela deve provar:
   - o método aceito pelo `get_escrow_detail_batch` (se o POST falhar, o aviso
     `escrow_detail_batch` aparece e a extração segue 1 a 1);
   - os campos BR presentes (`net_commission_fee`, `net_service_fee`, `pix_discount`,
     `escrow_amount_after_adjustment`);
   - se `items[].discounted_price` é subtotal da linha ou valor unitário. Hoje é tratado como
     subtotal, conferido contra `order_discounted_price`; se for unitário, a pendência
     `RECEITA_BRUTA_DIVERGENTE` acusa;
   - a unidade de `payout_amount` (reais × centavos).
5. **Conferência financeira.** Fechar um mês já fechado por planilha (Order.all da mesma Conta)
   e comparar pedido a pedido com a Renda do pedido da Central do Vendedor. Diferença esperada:
   o líquido da API inclui Devolução Fácil e AMS, que o Order.all não traz.
6. **Front.** Não há tela. O contrato do `summary` segue as chaves do fechamento por planilha
   para facilitar reaproveitar o drawer e o salvamento de entrega. Salvar em `entregas_cliente`
   fica fora do MVP.

### Decisões tomadas

- Competência por `create_time` (America/Sao_Paulo), igual ao Order.all por data de criação.
- Líquido definitivo só com liberação (`payout_amount`). O escrow é sempre rotulado como "previsto".
- Income Report fica fora do MVP: é assíncrono e o download não foi confirmado.
- O POST HTTP não aceita snapshot do cliente.

## Atualização 08/12/2026: app ERP habilitado (multi-app)

A causa do bloqueio foi provada em produção: o grant Marketing da conta 236 recebeu
`get_order_list` HTTP 403 `error_api_permission`. O fechamento agora usa **somente o grant ERP**.

Mudanças:
- `shopeeLiveConfig.js` ganhou `LIVE_APPS = [marketing, erp, produto]`. As ENV seguem o padrão
  `SHOPEE_LIVE_<APP>_PARTNER_ID/_PARTNER_KEY`. O TEST não mudou. `produto` está só reservado.
- `shopee_grants` **não precisou de migration**. O CHECK já aceitava `erp` e as unicidades já
  eram por `(conta, ambiente, app)` e `(ambiente, app, shop_id)`. A AAD da cifra e o lock de
  refresh já incluíam o app.
- O `refreshGrantLive` recusa `APP_DIVERGENTE`: a config de um app não renova o grant de outro.
- O worker de refresh percorre cada app configurado com a config do próprio app. App sem ENV é
  pulado, e o resumo sai em `porApp`.
- `GET /shopee/live/status` passou a trazer `apps.{marketing,erp,produto}`; a chave `marketing`
  foi mantida. `GET /shopee/live/contas?app=` devolve `grants` por app e `grant` = app pedido.
  O refresh manual responde com `app`.
- No `shopee-admin`, o seletor **App** (Marketing/ERP) controla links, refresh e colunas, e a
  coluna "Apps" mostra o estado de cada app.
- No coletor financeiro, `APP = "erp"`. O token provider exige o app e a API recusa um token de
  app diferente da config antes de qualquer chamada.

Testes da integração: `shopeeFechamentoApi` (67), `shopeeLiveOAuth`, `shopeeLiveRefresh` (2
asserções de formato atualizadas: `app` na resposta e `porApp` no resumo), `shopeeTestOAuth`,
`shopeeGatewayClient` e os do motor Shopee por planilha. Em PGlite rodaram
`scripts/shopeeGrantsMultiAppSqlCheck.js` (14: coexistência, Marketing intocado, isolamento,
cifra, refresh e seleção por app) e `scripts/shopeeGrantsSqlCheck.js`.

Gateway: além de `get_order_list` e `get_escrow_detail`, que já estão liberados, o MVP precisa de:
- `/api/v2/order/get_order_detail`: **obrigatório**. Sem ele a extração para (o path fica fora da allowlist).
- `/api/v2/payment/get_escrow_list`: **necessário para "liquidado"**. Sem ele tudo fica "previsto" e aparece a pendência `LIBERACOES_INDISPONIVEIS`.
- `/api/v2/payment/get_escrow_detail_batch`: opcional. Sem ele a extração segue 1 a 1, mais lenta.

## Atualização 08/12/2026: preparação da publicação controlada

Feito: períodos mês, `ultimos30` e `de`/`ate`; snapshot v2 sanitizado, com cobertura, app e
retomada; versão do cálculo; repasse previsto e liquidado separados; ADS ausente não vira zero;
Excel com Resumo, Cobertura, Produtos, Detalhamento, Pedidos, Pendências, Sem_custo, Auditoria e
Contrato; download autenticado `?formato=xlsx|snapshot`; rotas admin-only; piloto por
`SHOPEE_FECHAMENTO_API_CONTAS`; uma extração por Conta por vez.

Testes: `shopeeFechamentoApi` (85), `shopeeLiveOAuth`, `shopeeLiveRefresh`, `shopeeTestOAuth`,
`shopeeGatewayClient`, `fechamentoFinanceiroShopee` e `…RendaOficial`. Em PGlite rodaram
`shopeeGrantsMultiAppSqlCheck` (14) e `shopeeGrantsSqlCheck`.

### Checklist operacional

**1. Render (venforce-server).** Já existem `SHOPEE_LIVE_ERP_PARTNER_ID/KEY` e as variáveis
compartilhadas do LIVE. Acrescentar `SHOPEE_FECHAMENTO_API_CONTAS=<id da Conta piloto>`. O
`SHOPEE_LIVE_REFRESH_WORKER_ENABLED` fica como está: se estiver ligado, passa a renovar também o ERP.

**2. Shopee Open Platform (app ERP).** O app precisa estar Live com as permissões Order e Payment.
A redirect deve ter o mesmo domínio de `SHOPEE_LIVE_REDIRECT_URL`, e o IP `157.230.128.41` precisa
estar na whitelist **do app ERP**.

**3. Gateway (VPS)**, preservando os paths anteriores:
```
ssh -i ~/.ssh/venforce_gateway deploy@157.230.128.41
sudo cp -a /etc/shopee-gateway/gateway.env /etc/shopee-gateway/gateway.env.bak-$(date +%Y%m%d%H%M)
sudo grep ^SHOPEE_ALLOWED_PATHS= /etc/shopee-gateway/gateway.env        # conferir a lista atual
sudo sed -i '/^SHOPEE_ALLOWED_PATHS=/ s#$#,/api/v2/order/get_order_detail,/api/v2/payment/get_escrow_list,/api/v2/payment/get_escrow_detail_batch#' /etc/shopee-gateway/gateway.env
sudo grep ^SHOPEE_ALLOWED_PATHS= /etc/shopee-gateway/gateway.env        # sem duplicados, separados por vírgula
sudo systemctl restart shopee-gateway && sleep 2 && curl -s 127.0.0.1:8787/health   # {"ok":true}
sudo journalctl -u shopee-gateway -n 20 --no-pager
# rollback: sudo cp -a /etc/shopee-gateway/gateway.env.bak-<data> /etc/shopee-gateway/gateway.env && sudo systemctl restart shopee-gateway
```

**4. Ordem de publicação.** Primeiro o backend (API venforce-server, deploy manual), depois o
Portal (venforce-server-1, deploy manual). O Portal só muda o `shopee-admin` e não é obrigatório
para o piloto. Health check depois do deploy da API: `GET /shopee/live/status` (admin) deve mostrar
`apps.erp.configured: true`. Rollback: redeploy do deploy anterior no Render. Não há migration nem
mudança de schema.

**5. Autorizar a Conta piloto (ERP).** Pela tela `shopee-admin` (seletor App = ERP → "Gerar link
ERP") ou via API, com token de admin:
```
curl -s -X POST "$API/shopee/live/autorizar" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"clienteContaId": 236, "app": "erp"}'
```
Abrir a `url` em até 10 min e autorizar a loja; um deploy no meio invalida o link. Conferir com
`GET /shopee/live/status?clienteContaId=236`: deve haver um grant `app:"erp"` ativo ao lado do
Marketing.

**6. Primeira sonda LIVE** (Shell do Render, em `server/`):
```
node scripts/shopeeFechamentoApi.js --sonda --cliente <slug> --conta 236 --periodo ultimos30 --amostra 5
```

**7. Últimos 30 dias e novembro, com o Excel baixado direto na máquina do operador:**
```
curl -s -X POST "$API/financeiro/<slug>/shopee/fechamento-api?formato=xlsx" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"clienteContaId": 236, "periodo": "ultimos30"}' -o shopee-236-ultimos30.xlsx
curl -s -X POST "$API/financeiro/<slug>/shopee/fechamento-api?formato=xlsx" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"clienteContaId": 236, "periodo": "2026-11"}' -o shopee-236-2026-11.xlsx
# snapshot para recálculo/auditoria: mesmo POST com ?formato=snapshot -o snap.json
```
Alternativa pelo Shell, só para diagnóstico (arquivos efêmeros):
`node scripts/shopeeFechamentoApi.js --cliente <slug> --conta 236 --periodo ultimos30 --saida /tmp/fech`.
Sem `"ads"` no corpo, o resultado final fica nulo de propósito.

**8. Homologação contra a Renda oficial.** Na aba Pedidos, pegar 5 pedidos `liquidado` e 2
`previsto` e comparar "Líquido usado" e "Repasse liberado" com a Renda do pedido na Central do
Vendedor. Só depois disso a conciliação passa a "conciliado". **Ainda não há GO financeiro.**

### Bloqueios

- O repositório foi reparado em 08/12: 21 objetos vazios, efeito de um fetch interrompido por
  desligamento, foram movidos para `~/venforce-backups/shopee-fechamento-api-20261208-precommit/`
  (com manifesto) e recuperados da origin. O `git fsck` ficou limpo.
- A branch nasce de `f1bedda7`, e a `origin/main` está em `a0daea57` (#467 ShopFlashSale). Não há
  conflito: no `index.js` são regiões distintas. Os testes Shopee, os do Flash Sale e a prova SQL
  passaram na árvore combinada.
- Os pontos de contrato só se provam com a sonda LIVE: método do batch, unidade do
  `payout_amount` e granularidade do `discounted_price`.
