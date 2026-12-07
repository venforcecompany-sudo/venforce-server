# Plano de ativação — Sentinel S2 (carteira inteira)

Uma autorização única cobre: **merge do PR + variáveis abaixo no worker `venforce-sentinel`**. O worker faz auto-deploy a cada commit na main (rootDir `server`). A expansão depois disso é **automática e condicionada à saúde**: ninguém precisa liberar lote por lote.

A API (`venforce-server`, deploy manual) só precisa de deploy para **exibir** os campos novos em `/sentinel/operacao` (`polling.elegiveis/adiadas/maiorEsperaS/...`, sinais `polling_pausado_429` e `polling_contas_adiadas`). Não bloqueia a ativação; até lá, a linha `[sentinel-op]` do worker já mostra tudo.

## 1. Variáveis do worker `venforce-sentinel`

### Polling

| Variável | Hoje | Final | Observação |
|---|---|---|---|
| `SENTINEL_WORKER_ENABLED` | `true` | `true` | sem mudança |
| `SENTINEL_CONTAS_ALLOWLIST` | `3,41,86` | `*` | todas as contas ML com conta ativa, seller e cliente ativo |
| `SENTINEL_CONTAS_BLOQUEADAS` | — | *(vazio)* | válvula para tirar uma conta sem mexer no resto |
| `SENTINEL_NOVAS_CONTAS_POR_CICLO` | — | `3` | padrão; 77 contas ≈ 26 ciclos ≈ 1 h 20 se tudo saudável |
| `SENTINEL_CONTA_MAX_MS` | — | `60000` | padrão; fatia de tempo por conta |
| `SENTINEL_MAX_CHAMADAS_CICLO` | — | `3000` | padrão; orçamento global do ciclo |
| `SENTINEL_MAX_CHAMADAS_POR_CONTA` | `500`* | `500` | padrão |
| `SENTINEL_POLLING_PAUSA_429_MIN` | — | `15` | padrão; usa o Retry-After quando maior |
| `SENTINEL_INCIDENTES_INTERVALO_MS` | — | `900000` | padrão |
| `SENTINEL_PACK_VERIFICACAO_MS` | — | `3600000` | padrão; reverificação de pedidos de pack pelo atalho |
| `SENTINEL_POLL_INTERVAL_MS` / `SENTINEL_CICLO_MAX_MS` / `SENTINEL_LOOKBACK_HOURS` / `SENTINEL_OVERLAP_MS` | — | sem mudança | 180000 / 300000 / 24 / 2 h |

\* valor padrão do código; conferir no painel antes de mexer.

Todas as novas têm padrão no código: na prática **só muda `SENTINEL_CONTAS_ALLOWLIST`**.

### Billing (conciliação da comissão)

| Variável | Hoje | Final |
|---|---|---|
| `SENTINEL_CONCILIACAO_AGENDADA_ENABLED` | `true` | `true` |
| `SENTINEL_CONCILIACAO_CONTAS` | `41` | `*` (contas elegíveis **já monitoradas** pelo polling, resolvidas a cada execução) |
| `SENTINEL_CONCILIACAO_INTERVAL_MS` | 6 h | `3600000` |
| `SENTINEL_CONCILIACAO_MAX_CHAMADAS_EXECUCAO` | 20 | `300` |
| `SENTINEL_CONCILIACAO_MAX_CHAMADAS_CONTA` | 8 | `12` |
| `SENTINEL_CONCILIACAO_MAX_PEDIDOS_CONTA` | 60 | `60` |
| `SENTINEL_CONCILIACAO_INTERVALO_CHAMADAS_MS` | 1000 | `500` |
| `SENTINEL_CONCILIACAO_EXECUCAO_MAX_MS` | 120000 | `420000` |
| `SENTINEL_CONCILIACAO_JANELA_DIAS` / `MATURIDADE_HORAS` | 30 / 6 | sem mudança |

Dimensionamento: ~2.850 pedidos/dia ⇒ ~2.900 `/discounts` + ~50 lotes de Billing + reconsultas em lote ≈ **3.400 chamadas/dia ≈ 142/h**. Com 300/h sobra ~158/h para o histórico. O teto de 12 por conta faz cada execução passar por **todas** as contas com pedido novo (necessidade em regime ≈ 2–3 chamadas/conta/h; 77 × 3 ≈ 231 < 300). Pedido novo vem antes do histórico dentro da conta (tiers da seleção), e a rotação entre contas é por antiguidade: **o histórico nunca bloqueia pedido novo**. Pior caso de duração: 300 × (0,5 s + ~0,3 s de latência) ≈ 4 min < 7 min.

Limitação honesta: o histórico de 30 dias anterior à ativação (~85 mil pedidos) não cabe inteiro nesse ritmo (~3.800/dia extras); o que passar de 30 dias sai da janela sem consulta e aparece no sinal `cobertura_perdida`. Pedidos a partir da ativação ficam cobertos.

## 2. Como a expansão acontece (sem ação manual)

1. Deploy com `*`: as contas 3, 41 e 86 continuam primeiro (já têm checkpoint).
2. A cada ciclo de 3 min, entram até 3 contas novas — **só se o ciclo anterior foi saudável**: concluído, nenhuma conta adiada, sem pausa 429, sem estouro de orçamento e duração < 80% de `SENTINEL_CICLO_MAX_MS`.
3. Carga inicial de cada conta = 24 h de pedidos dentro dos tetos por conta/ciclo; se não couber, a conta retoma no ciclo seguinte (checkpoint só avança por janela completa) e a admissão pausa sozinha até normalizar.
4. Lotes lógicos para acompanhar: as contas entram por id (as já monitoradas primeiro). Sem ação entre lotes.

Estimativa em regime (medida no teste de escala: **1 chamada/conta/ciclo quando nada mudou**): ~77 buscas + ~40 chamadas de pedidos alterados + ~4 de reverificação de pack ≈ **120 chamadas por ciclo de 3 min (< 1 chamada/s)**. Hoje, só 3 contas, o ciclo faz ~50.

## 3. Acompanhamento (primeiras 2 h e primeiro noturno)

- Log do worker: `[sentinel-op]` → `elegiveis`, `atendidas`, `adiadas`, `admitidas`, `aguardandoAdmissao` (deve cair até 0), `maiorEsperaS`, `inalterados`, `pausa429Ate`.
- `/sentinel/operacao` (após deploy da API): `worker.polling.*` + sinais.
- Render: RSS do worker e CPU/conexões do Postgres.

## 4. Critérios de interrupção / rollback

Interromper (voltar a allowlist) se, depois da admissão terminar:

- `polling_429` acionado mais de 2 vezes em 1 h;
- `maiorEsperaS` > 900 s por mais de 3 ciclos seguidos (sinal `polling_contas_adiadas`);
- `SENTINEL_SEM_PROGRESSO` em qualquer conta por mais de 1 h;
- RSS do worker > 400 MB;
- CPU do Postgres sustentada > 50% ou conexões > 40.

**Rollback (só variáveis, sem deploy de código):**

```
SENTINEL_CONTAS_ALLOWLIST=3,41,86
SENTINEL_CONCILIACAO_CONTAS=41
SENTINEL_CONCILIACAO_INTERVAL_MS=21600000
SENTINEL_CONCILIACAO_MAX_CHAMADAS_EXECUCAO=20
SENTINEL_CONCILIACAO_MAX_CHAMADAS_CONTA=8
```

As contas que saem ficam com checkpoint parado (aparecem como atrasadas — honesto). Rollback parcial: `SENTINEL_CONTAS_BLOQUEADAS=<ids>`. Rollback de código: reverter o merge na main (o worker redeploya sozinho); o comportamento com lista explícita é idêntico ao anterior, exceto pelo atalho e pela pausa 429.

## 5. Infraestrutura

Não precisa upgrade: Postgres em 2–6% de CPU e ~350 MB; worker em 0,3% de CPU e ~150 MB; as tabelas do Sentinel crescem ~57 MB/mês com a carteira inteira. Pool do polling continua com 2 conexões, Billing com 1 + lock. Ponto de atenção que **não é do Sentinel**: disco de 10 GB sem autoscaling em 53%, dominado pela Central de Vendas.
