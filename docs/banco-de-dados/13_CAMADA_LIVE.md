# 13 — Camada LIVE da Central de Vendas

Camada **complementar** ao sync noturno: pedidos ML que mudaram depois do
último fechamento ficam visíveis durante o dia, com resultado provisório.
O noturno continua sendo a fonte oficial; a LIVE não reescreve nada dele.

## Peças

| Peça | Arquivo |
|---|---|
| Tabelas (manual, fora do boot) | `server/sql/migrations/20261203_central_vendas_live.sql` |
| Flags | `server/services/centralVendas/live/centralVendasLiveConfig.js` |
| Persistência (upsert, fila, incorporação, limpeza) | `.../live/centralVendasLiveRepository.js` |
| Cálculo (motor atual, sem cópia) | `.../live/centralVendasLiveCalculo.js` |
| Coleta (webhook + incremental, orçamento, 429) | `.../live/centralVendasLiveService.js` |
| Worker (tick 30 s, 1 conta por vez, pausa noturna) | `.../live/centralVendasLiveWorker.js` |
| Leitura combinada (oficial + LIVE) | `.../live/centralVendasLiveLeitura.js` + `centralVendasReadService.js` |
| Selos na tela | `Portal/fechamentos-api.js` (`tagLive`, `liveStatusHtml`) |

### Tabelas

- `central_vendas_live_pedidos`: 1 linha por (conta, pedido), mutável, ~1,3 kB.
  Guarda só a saída do motor (pedido/itens/componentes), nunca o JSON do ML.
- `central_vendas_live_fila`: avisos `orders_v2` deduplicados (persistente).
- `central_vendas_live_contas`: marca d'água, ritmo adaptativo, lease, erros.

As FKs são só para `clientes`/`cliente_contas`, com ON DELETE CASCADE. Nenhuma
FK aponta para imports. **Rollback:** `DROP TABLE` das 3 tabelas. O código
detecta tabela ausente e fica inerte.

## Garantias

- **Versão:** um evento atrasado nunca sobrescreve um mais novo
  (`order.last_updated`). Conteúdo igual (mesmo digest) não gera escrita.
- **Nulo nunca vira zero.** Falta de frete, custo ou pack marca a linha como
  `incompleto`; caso contrário ela é `provisorio`. Billing/Discounts não são
  exigidos. O rebate é tratado pelo próprio motor, sem segundo desconto.
- **Sem dupla contagem:** o pedido oficial prevalece. Se o pedido mudou
  depois do fechamento, a tela mostra o selo "Mudou hoje", mas os valores
  continuam os do fechamento.
- **Incorporação provada:** a linha LIVE só é considerada incorporada quando
  existe um import publicado da mesma conta e competência, criado depois da
  versão LIVE, que contém o pedido (linha própria ou vínculo de reuso). Data
  coberta sozinha não basta.
- **Limpeza:** apaga só linhas incorporadas há mais de N dias (padrão 3), em
  lotes. Nunca toca imports.
- **Não compete com outros jobs:**
  - pausa na janela do noturno (02:30–05:30 local);
  - adia a conta enquanto o sync oficial dela roda;
  - pausa compartilhada `live_orders_429` na mesma tabela de controle do
    Sentinel;
  - orçamento de chamadas por conta e por ciclo.

## Flags (todas desligadas por padrão)

| Env | Efeito |
|---|---|
| `CENTRAL_VENDAS_LIVE=true` | liga a coleta |
| `CENTRAL_VENDAS_LIVE_CONTAS=41` ou `*` | contas da coleta (vazia = nenhuma) |
| `CENTRAL_VENDAS_LIVE_LEITURA=true` | leitura combinada; exige a conta na lista |
| `..._INTERVALO_MIN_S` / `_MAX_S` | ritmo do incremental (600 / 3600) |
| `..._ORCAMENTO_CHAMADAS` | teto de chamadas ML por conta por ciclo (60) |
| `..._PAUSA_NOTURNO` | janela sem LIVE (`02:30-05:30`) |

Além das flags, a requisição pode desligar a LIVE com `?live=0`.

## Custo estimado

- **Volume:** uma conta de 18 mil pedidos/mês tem cerca de 600 pedidos/dia.
  Cada mudança custa cerca de 1 GET do pedido + 1 de frete. A varredura de
  recuperação custa 1 chamada a cada 50 pedidos alterados.
- **Disco:** cerca de 1,3 kB × pedidos não incorporados. Com a limpeza de 3
  dias, fica em torno de 2–3 MB por conta grande.
- **Memória:** caches de custo (10 min) e frete (3 h, máximo de 20 mil
  entradas). Processa 1 conta por vez.

## Piloto (depende de autorização)

1. Aplicar `20261203_central_vendas_live.sql` em produção (manual).
2. Fora da janela noturna (o deploy de env mata runs), definir:
   - `CENTRAL_VENDAS_LIVE=true`
   - `CENTRAL_VENDAS_LIVE_CONTAS=<conta piloto>`
   - `CENTRAL_VENDAS_LIVE_LEITURA=true`
3. Observar por 1 dia:
   - `central_vendas_live_contas.estat` (chamadas, 429, cobertura);
   - tamanho da tabela;
   - paridade LIVE × noturno do dia seguinte;
   - linhas incorporadas.
4. Desligar = remover as envs. Não é preciso apagar nada.
