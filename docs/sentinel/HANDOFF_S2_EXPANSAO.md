# HANDOFF — Sentinel S2: expansão para toda a carteira elegível

Diagnóstico de 07/12/2026 (~15:05 UTC). **Implementação CONCLUÍDA em 07/12/2026** (seções 4–7 = estado final). Plano de ativação: `docs/sentinel/PLANO_ATIVACAO_S2.md`.

## 0. Ambiente e regras

- Worktree: `/home/user/Documentos/wt-sentinel-s2`, branch `feat/sentinel-s2-expansao-carteira`. Foi criada de `origin/main` `6eabdbd7` (merge do #464), sem upstream.
- `server/node_modules` é um symlink para `/home/user/Documentos/venforce_scanner_x1/server/node_modules`. Está no gitignore; não commitar.
- Backup do diff em andamento: `~/venforce-backups/sentinel-s2-wip/s2-wip-20261207.patch`.
- O terminal principal (`venforce_scanner_x1`) está na branch `fix/shopee-incentivo-cupom` e não deve ser tocado.
- Nunca rodar git dentro de `server/`.
- `server/.env` aponta para PRODUÇÃO: nunca ler e nunca subir o backend local.
- PostgreSQL local de teste: binários e dados em `~/.cache/vf-pg18`. Os testes `*.postgres.cjs` usam `SENTINEL_TEST_DATABASE_URL=postgres://vf@127.0.0.1:<porta>/postgres` e recusam host que não seja local.
- Render, pelo MCP, só em leitura:
  - workspace `tea-d6oraotactks73f5gvq0`;
  - Postgres `dpg-d75ce3cr85hc73f2r490-a`;
  - worker `venforce-sentinel` = `srv-dbh28b9srm7s73f26v9g`. Faz auto-deploy a cada commit na main, com rootDir `server`. Merge que toca só `Portal/` não redeploya;
  - API `venforce-server` = `srv-d6orbs4r85hc7385psog`, deploy manual;
  - Portal `venforce-server-1` = `srv-d760irffte5s7393lfq0`, deploy manual.

### Autorizações da missão (texto original do usuário)

- **Autorizado:** diagnóstico em leitura, implementação local, testes, commits na branch exclusiva, push e abertura do PR depois que os testes passarem.
- **Não autorizado:**
  - merge;
  - deploy;
  - alteração de flags;
  - ativação de novas contas;
  - escritas operacionais em produção;
  - alteração das fórmulas financeiras;
  - mudanças no frontend;
  - pausa ou alteração de preços.
- Sem Redis, microsserviços ou workers novos sem necessidade comprovada.
- Não fazer teste de carga contra o ML real.
- Medições antigas não valem como atuais.
- Falta de base de custos não impede o monitoramento: o Sentinel aponta a pendência sem afirmar prejuízo.

### Critérios de aceite (entrega conclusiva exigida)

O usuário pediu que a entrega final responda objetivamente:

1. O que impedia o Sentinel de monitorar toda a carteira?
2. O que foi corrigido?
3. Quantas contas são elegíveis?
4. A infraestrutura atual suporta todas elas?
5. O que ainda impede a ativação integral, se houver?
6. Quais testes comprovam a preparação?
7. Qual é o link do PR?
8. Qual será a configuração final de produção?

Também é obrigatório:
- salvar um handoff persistente (este arquivo, a ser atualizado no fim);
- entregar o plano de ativação em poucos lotes, com uma autorização única e avanço automático condicionado à saúde;
- não encerrar só com recomendações: resolver os bloqueadores reais.

O polling precisa ter:
- agendamento justo e persistente;
- nenhuma conta esquecida para sempre;
- prioridade para contas atrasadas;
- limites de consumo por conta e globais;
- proteção contra contas grandes que monopolizam o ciclo;
- checkpoints preservados;
- recuperação após reinício;
- idempotência;
- controle da carga inicial;
- menos consultas repetidas;
- observabilidade de contas atendidas, adiadas e atrasadas.

O Billing precisa:
- ser dimensionado;
- não deixar o histórico bloquear para sempre os pedidos novos;
- não bloquear o polling;
- separar cobertura de monitoramento, de cálculo e de conciliação.

Os testes de escala precisam cobrir:
- dezenas de contas, com volumes diferentes;
- esgotamento de orçamentos;
- atendimento justo;
- reinícios e interrupções;
- checkpoints;
- falhas de autenticação;
- 429;
- isolamento entre contas;
- ausência de duplicações;
- convivência entre polling e Billing;
- regressão financeira.

## 1. Diagnóstico de produção (leitura feita em 07/12/2026, 14:55–15:02 UTC)

### 1.1 Contas Mercado Livre (`cliente_contas`, marketplace `meli`)

São 98 no total.

**77 elegíveis** (conta ativa, cliente ativo, com seller e grant `valid` não substituído):

`1,2,3,6,7,8,9,10,11,12,14,15,16,17,18,19,21,23,24,25,27,30,31,34,35,37,38,39,41,42,43,45,46,47,48,49,50,51,58,62,65,66,67,71,76,81,82,83,86,87,90,92,94,95,97,98,102,103,110,148,149,150,151,152,204,206,229,243,244,246,248,253,255,257,259,260,262`

Dessas, 13 contas elegíveis não têm base de custos vinculada (`base_cliente_vinculos` = 0): 7, 23, 30, 31, 35, 45, 50, 103, 148, 243, 257, 260, 262. Isso não as impede: o Sentinel registra `sem_custo` e não afirma prejuízo.

**21 impedidas:**

| Motivo | Contas |
|---|---|
| Cliente inativo | 4, 36 |
| Conta inativa | 56, 57, 59, 63, 64, 72, 75, 111, 234, 250 |
| Sem seller (`external_account_id` nulo) | 107, 108, 109, 231, 251, 252, 263 |
| Grant revogado | 32 |
| Sem grant | 13 |

Polling ativo hoje: contas **3, 41 e 86**. Checkpoints em dia (atraso de 1 a 7 s), sem erro.

### 1.2 Volume de pedidos

A fonte é `central_vendas_live_pedidos`, que tem a carteira inteira desde 04/12. O campo `data_pedido` é uma data, e a média de 3 dias inclui o fim de semana de 04 a 06/12.

- **Total da carteira:** cerca de 2.850 pedidos/dia, ou cerca de 85 mil/mês.
- **Maiores contas (pedidos/dia):**

  | Conta | Pedidos/dia |
  |---|---|
  | 66 | 465 |
  | 253 | 211 |
  | 260 | 204 |
  | 25 | 158 |
  | 9 | 110 |
  | 255 | 94 |
  | 35 | 93 |
  | 86 | 93 |
  | 83 | 89 |
  | 23 | 78 |
  | 98 | 76 |
  | 11 | 74 |
  | 81 | 64 |
  | 71 | 61 |
  | 31 | 53 |
  | 30 | 47 |
  | 229 | 41 |
  | 46 | 39 |
  | 42 | 37 |

  As demais ficam abaixo de 35/dia. Cerca de 20 contas têm menos de 5/dia.

- **No Sentinel (`sentinel_pedidos`):**

  | Conta | Pedidos gravados | Média 30 d | Média 7 d |
  |---|---|---|---|
  | 3 | 246 | 6,0/dia | 10,6/dia |
  | 41 | 1.196 | 6,8/dia | 3,4/dia |
  | 86 | 3.285 | 84/dia | 118/dia |

### 1.3 Polling: o gargalo real medido nos logs `[sentinel-op]` de 07/12

O ciclo roda a cada 3 min e dura 5 a 20 s para as 3 contas.

A conta 86 relê cerca de 85 pedidos e faz cerca de 50 chamadas ao ML **por ciclo**, mas só **grava 2 a 4**. Por volta das 12:52 foram 309 pedidos e 166 chamadas. O custo é cerca de 0,6 chamada ao ML por pedido relido, crescendo de forma linear (contas 3 e 41 seguem a mesma proporção).

Há duas causas:
- **Sobreposição de 2 h:** `SENTINEL_OVERLAP_MS`, padrão 2 h. Cada ciclo relê todos os pedidos atualizados nas últimas 2 h, ou seja, cada pedido é relido cerca de 40 vezes.
- **Chamadas de pack repetidas em todo ciclo:** para pedidos estáveis com a mesma `date_last_updated`, o frete gravado já é reaproveitado (`sentinelPedidoService.processarPedido`, ~linha 499). Mas `resolverEnvio` (`sentinelEnvioPack.js`) faz `GET /packs/:id` em **todo ciclo** para cada pedido com `pack_id`. O cache é só do ciclo. Pedido de pack compartilhado também rebusca o frete do shipment.

Todos os pedidos das últimas 2 h estavam `confirmada` (estáveis).

Projeção linear para a carteira (cerca de 2.850/dia): **cerca de 1.400 chamadas por ciclo de 3 min**, ou cerca de 680 mil por dia. Isso estoura `SENTINEL_CICLO_MAX_MS` (300 s) e, com a seleção por ordem de id e sequencial, as contas de id alto **nunca** seriam atendidas (starvation). Também há alto risco de 429, porque o IP e o app do ML são compartilhados com o Portal.

Outros fatos do polling:
- No 429, o polling hoje só retenta (`mlGetComRetry`: 4 tentativas com backoff) e segue para a próxima conta. Não existe pausa global.
- Desde 24/11 não há logs de warn/error nem 429 do worker do Sentinel.

### 1.4 Billing

- **Configuração em produção:** ligado só na conta 41, intervalo de 6 h. A última execução, às 09:09Z, fez 2 chamadas e 5 gravações.
- **Conciliações gravadas:** 41 = 229 linhas; 3 = 2; 86 = 2.
- **Custo por pedido:** todo pedido da 41 precisou de `/discounts`. Um pedido novo custa cerca de 1 chamada de `/discounts`, mais 1 chamada de Billing a cada 60 pedidos. Reconsultas usam o Billing em lote, com os descontos em cache.
- **Esgotadas:** há muitas linhas `esgotada` (61 TARIFA_LIQUIDA_COMPROVADA e 24 NAO_CONCILIADO), porque o documento continua provisório depois de `maxObservacoes` = 10.
- **Pausa de 429 compartilhada:** a chave `billing_429` de `sentinel_conciliacao_controle` também é usada pela Central (`centralVendasComposicaoColeta`). A pausa de 07/12 (até 15:26Z) foi motivada por `central_vendas_composicao_coleta: 429`. A coordenação entre os dois é intencional.
- **Outros 429 registrados em `sentinel_conciliacao_controle` (de outros motores):**
  - `live_orders_429` da Central LIVE: 6 ocorrências, a última às 08:40Z de 07/12;
  - `billing_periods_429`: 5 ocorrências, em 05/12.
- **Pedidos novos primeiro:** a seleção (`sentinelConciliacaoRepositorio.montarSelecionarSql`) já prioriza pedido novo. A ordem dos tiers é:
  - tier 0: reprocessamento com descontos em cache;
  - tier 1: pedido novo com incidente;
  - tier 2: pedido novo, do mais recente para o mais antigo;
  - tier 3: reconsulta;
  - tier 4: esgotada.

  O tier 0 tem cota própria. Logo, o histórico não bloqueia os pedidos novos.
- **Rotação entre contas:** `ordenarContasPorAntiguidade` usa MAX(atualizado_em) da conciliação, que funciona como rodízio.

### 1.5 Infraestrutura (Render, 30/11 a 07/12)

- **PostgreSQL** `venforce-db`, plano 0.5c-1g:
  - CPU média de 2 a 6% do limite;
  - memória por volta de 350 MB de 1 GB, com picos de 530 a 830 MB;
  - 1 a 10 conexões ativas, com 20 sessões no momento da leitura e `max_connections` 103;
  - disco de 10 GB **sem autoscaling**, com o banco em **5,3 GB** (53%). Quem domina é a Central: `central_vendas_componentes` 2,5 GB, `central_vendas_pedidos` 0,95 GB, itens 0,89 GB;
  - as tabelas do Sentinel ocupam cerca de 3,9 MB no total (`sentinel_pedidos` 3,1 MB para 4.727 linhas, cerca de 670 B por pedido com índices).
- **Worker** `venforce-sentinel`, 0.5 CPU / 512 MB: CPU entre 0,1 e 0,3%, RSS entre 120 e 150 MB. O pool do polling tem 2 conexões e o do Billing, 1 + o lock.
- **Convivência:** a Central LIVE já faz polling de pedidos da carteira inteira, com pausa própria em `live_orders_429`. O noturno e a coleta de composição usam a chave `billing_429`.

### 1.6 Crescimento estimado do banco com a carteira inteira

- `sentinel_pedidos`: cerca de 2.850 × 670 B ≈ 1,9 MB por dia, cerca de 57 MB por mês e cerca de 0,7 GB por ano.
- Conciliação: ordem de grandeza parecida ou menor.
- Não é preciso upgrade de banco nem de worker. O ponto de atenção do disco (53% de 10 GB, sem autoscaling) vem da Central, não do Sentinel.

## 2. O que impede monitorar a carteira inteira

1. **Reprocessamento redundante na sobreposição de 2 h:** cerca de 0,6 chamada por pedido relido em cada ciclo, sobretudo `/packs`. Em escala, gera cerca de 1.400 chamadas por ciclo.
2. **Seleção sequencial por ordem de id com prazo global:** com o ciclo excedendo 300 s, as contas finais ficam sem atendimento para sempre.
3. **Sem limite global de chamadas por ciclo e sem fatia de tempo por conta:** uma conta grande (66 tem 465 pedidos/dia; na carga inicial, 24 h × cerca de 1,6 chamada por pedido ≈ 750 chamadas) monopoliza o ciclo.
4. **Sem pausa global do polling em 429:** com 77 contas, um 429 seria repetido conta a conta.
5. **Allowlist manual por id:** não há modo "todas as elegíveis" nem admissão progressiva condicionada à saúde.
6. **Billing:** só a 41 está ligada, com intervalo de 6 h e orçamento de 20 chamadas por execução e 8 por conta. Isso não acompanha cerca de 2.900 `/discounts` por dia. Não há modo "todas".

## 3. Arquitetura escolhida (a mais simples que sustenta o volume)

O desenho continua com o mesmo worker, o mesmo processo, sem Redis e sem migration. O estado persistente que já existe é reaproveitado:

- `sentinel_checkpoints.ultima_execucao_em`;
- a existência de checkpoint, que indica conta admitida;
- `sentinel_conciliacao_controle`, para as pausas.

### Agendamento justo e persistente

- A cada ciclo as contas são ordenadas por `ultima_execucao_em ASC`, com `NULLS FIRST` e o id como desempate. Quem foi atendido há mais tempo vai primeiro. Uma conta adiada continua sendo a mais antiga e vai primeiro no próximo ciclo, então nunca é esquecida.
- O estado está no banco, então sobrevive a reinício e deploy.
- Contas que já têm checkpoint vêm antes das contas novas.

### Admissão controlada (carga inicial e expansão progressiva)

- Conta sem checkpoint é "nova".
- Entram no máximo `SENTINEL_NOVAS_CONTAS_POR_CICLO` (padrão 3) por ciclo, e **só quando o ciclo anterior foi saudável**. Saudável significa:
  - resultado concluído;
  - nenhuma conta adiada;
  - sem pausa de 429;
  - duração abaixo de 80% de `SENTINEL_CICLO_MAX_MS`.
- Isso é a **expansão automática condicionada à saúde**: com `SENTINEL_CONTAS_ALLOWLIST=*`, as 77 entram em cerca de 26 ciclos, mais ou menos 1h20 se tudo estiver saudável. Se a saúde piorar, a admissão para sozinha.
- No primeiro ciclo depois de um reinício a saúde é desconhecida; tratar como saudável, mas ainda limitado a N contas.

### Limites

- `SENTINEL_CONTA_MAX_MS` (padrão 60 s): fatia de tempo por conta. O prazo da conta é `min(prazo do ciclo, início da conta + fatia)`.
- `SENTINEL_MAX_CHAMADAS_CICLO` (padrão 3000): orçamento global do ciclo. A conta recebe `min(SENTINEL_MAX_CHAMADAS_POR_CONTA, restante global)`. Sem restante, as contas que faltam ficam **adiadas**.
- Os checkpoints continuam avançando só por janela completa, como hoje: estourar a fatia ou o orçamento retoma no próximo ciclo sem perda.

### 429

- O primeiro 429 numa conta marca `escopo.limite429`: o ciclo para essa conta e todas as seguintes.
- Grava a pausa global `polling_429` em `sentinel_conciliacao_controle`, pela conexão do lock, com `max(SENTINEL_POLLING_PAUSA_429_MIN, Retry-After)`. A tabela já existe em produção e a nova chave é só uma linha nova, sem migration. Se a tabela não existir, só faz log.
- No início do ciclo, se `polling_429` **ou `live_orders_429`** (mesmo recurso `/orders`, mesmo app) estiver em vigor, o ciclo é pulado com o resultado `pausa_429`.
- Um 429 nunca conta tentativa nem coloca o pedido em quarentena.

### Avaliação de incidentes

- `avaliarIncidentesConta` passa a rodar só quando a conta gravou algo no ciclo ou quando passou `SENTINEL_INCIDENTES_INTERVALO_MS` (padrão 15 min) desde a última avaliação.
- O controle fica num Map em memória, passado pelo worker em `deps.estadoIncidentes`. Sem o Map (testes, run-once), avalia sempre, como hoje.

### Observabilidade

O resultado do ciclo traz:
- contas atendidas, adiadas (ids não alcançados), admitidas, aguardando admissão e elegíveis;
- `maiorEsperaS`, o maior `now − ultima_execucao_em` entre as habilitadas;
- total de chamadas, inalterados e pausa.

Esses dados vão para a linha `[sentinel-op]` e para o heartbeat `worker_processo`, em `estado.polling`, com campos aditivos. A API (`sentinelOperacao.lerWorker`) passa a expor esses números numa lista branca, como mudança aditiva. Isso exige deploy da API depois, mas não bloqueia nada.

O atraso por conta já existe pelos checkpoints (`/sentinel/operacao`, `contas[].polling`).

### Modo "todas as elegíveis"

- `SENTINEL_CONTAS_ALLOWLIST=*` seleciona:
  `cliente_contas` ativa + `meli` + `external_account_id` não nulo + `clientes.ativo = true`, excluindo `SENTINEL_CONTAS_BLOQUEADAS`.
- O grant **não** entra no filtro. Grant inválido aparece como `erroGrant` em `/operacao`; é honesto e barato, porque nenhuma chamada ao ML acontece.
- A lista explícita continua funcionando exatamente como hoje.

### Billing

- `SENTINEL_CONCILIACAO_CONTAS=*` seleciona as contas elegíveis **que já têm checkpoint**, ou seja, que já são monitoradas. A lista é resolvida a cada execução.
- O agendador (`sentinelAgendaBilling.js`, linha ~380, `contaIds: cfg.contas`) passa `todas: true` para `executarColeta`, que resolve os ids no banco.
- O heartbeat mostra `todas: true`.

### Cobertura

O `/sentinel/operacao` já separa:
- polling (`contas[].polling`) = monitoramento;
- `estado_margem` / cobertura = cálculo;
- conciliação = Billing.

Basta documentar. Se faltar algum contador, adicionar de forma aditiva.

## 4. Fast path: evitar requisições redundantes sem ignorar mudanças financeiras

Implementado em `inalteradoNaJanela` + `carregarEstadoJanela` (`sentinelPollingWorker.js`). Um pedido relido na sobreposição é pulado **sem chamada ao ML e sem escrita** só quando valem TODAS:

1. existe linha em `sentinel_pedidos`;
2. `estado_margem` estável (`confirmada`, `sem_custo`, `custo_ambiguo`) — provisória nunca é pulada;
3. `date_last_updated` idêntica ao milissegundo;
4. pedido não está em `retentando`;
5. modo sombra da evidência desligado;
6. **custo e imposto gravados por item iguais aos da base ATUAL** (`divergenciaDeItens`, a mesma detecção por conteúdo do recálculo por base; índice de custo com cache do ciclo, 1 consulta por base);
7. **pack ou envio compartilhado** (pack_id, ou mesmo shipment com mais de um pedido na janela): só se o pedido foi verificado por completo (/packs + rateio dos irmãos) há menos de `SENTINEL_PACK_VERIFICACAO_MS` (1 h), na memória do worker. Sem essa memória (run-once, testes) nunca pula.

O pulo conta como `pulado` em `porResultado` (mesmo significado de antes) e em `resumo.inalterados`.

### Ressalvas do diagnóstico — RESOLVIDAS

- **Reclamações/devoluções que não mudam `date_last_updated`:** verificado no código — o Sentinel **não consulta pós-venda** (`sentinelPedidoService`: `claimsMap` vazio, `claims_verificado=false` sempre). Os únicos insumos do ML são order, pack e shipment. Devolução/cancelamento mudam `status` + `date_last_updated` e são reprocessados. Nada que era coberto deixou de ser.
- **Mudança de base de custos dentro da sobreposição:** antes, o processamento completo recalculava com a base atual e regravava se o hash mudasse. Agora o atalho exige custo/imposto iguais à base atual (condição 6): divergiu ⇒ reprocessa como antes. **Não depende de `SENTINEL_RECALC_BASE_ENABLED`** (que segue desligado, com a regra de vigência de 17/11 intacta).
- **Achado extra (pelos testes):** o caminho `pulado` antigo também corrigia irmão de pack desalinhado (`irmaosDesalinhados`). Coberto pela condição 7: correção em até 1 h, e imediata em qualquer mudança do pedido ou do irmão.
- **Achado extra (regressão evitada):** a parada em 429 do cliente ML quebrava a detecção de 429 do Billing (o coletor precisa da resposta). Agora é opt-in (`criarEscopoMl({ parar429: true })`, só o polling).

## 5. Arquivos alterados

```
server/services/sentinel/sentinelMlClient.js           429 ⇒ parada do escopo (opt-in do polling)
server/services/sentinel/sentinelPollingWorker.js      fast path, executarCiclo S2, listarContasMeli(*), pausa 429, ordenarCiclo/planejarCiclo
server/workers/sentinelWorker.js                       lerSelecao (*, bloqueadas), admissão por saúde, Maps de incidentes/packs, heartbeat/[sentinel-op]
server/services/sentinel/sentinelAgendaBilling.js      SENTINEL_CONCILIACAO_CONTAS=* ⇒ todas
server/services/sentinel/sentinelConciliacaoColetor.js executarColeta({ todas })
server/services/sentinel/sentinelConciliacaoRepositorio.js contasMonitoradasMeli
server/services/sentinel/sentinelOperacao.js           campos S2 (lista branca) + sinais polling_pausado_429 / polling_contas_adiadas
server/tests/sentinelEscalaUnit.test.js                novo (9 testes puros)
server/tests/sentinelEscalaCarteira.postgres.cjs       novo (157 checks, 77 contas)
server/tests/sentinelWorkerAgendado.test.js            chaves aditivas da linha [sentinel-op]
docs/sentinel/PLANO_ATIVACAO_S2.md                     novo
```

`workers/sentinelConciliacaoWorker.js` (processo legado) não foi alterado: com `*` ele lê lista vazia e fica desligado (não quebra).

## 6. Testes executados (07/12/2026)

- `sentinelEscalaCarteira.postgres.cjs` (PG 18 local): **157 checks OK** — 77 contas na distribuição real, seleção `*` (impedidas/bloqueada fora), admissão em ⌈76/10⌉=8 ciclos, 667 pedidos sem duplicação, regime = **1 chamada/conta** (só `/orders/search`) e 0 escritas, cancelamento reprocessado, custo novo recalculado, provisória reprocessada, orçamento global curto ⇒ adiadas atendidas primeiro e todas servidas, conta grande não monopoliza, reinício no meio com checkpoints preservados e retomada pelas não atendidas, 401 isolado, 429 ⇒ pausa global (Retry-After) sem exceção/quarentena e 0 chamadas no ciclo seguinte, pausa `live_orders_429` respeitada, Billing `*` em paralelo ao polling.
- `sentinelEscalaUnit.test.js`: 9/9.
- Todos os `sentinel*.test.js` (15) e `sentinel*.postgres.cjs` passam, inclusive as paridades financeiras (`sentinelE0Paridade`, `sentinelCustoParidade`) **sem alteração**. Exceções pré-existentes idênticas na main 6eabdbd7: `sentinelIncidentes.postgres.cjs` (falha em "persistência após restart") e `sentinelUnificacao.postgres.cjs` (exige `UNIFICACAO_TEST_DATABASE_URL`).
- Suíte completa arquivo a arquivo (460 `*.test.js`): mesmas 4 falhas da main (`basesTiktok`, `designStudioWorkspace`, `meliAnunciosOrdenacaoGlobal`, `mlTokenService`); zero regressão. O `run-all` para na `basesTiktok` nas duas árvores.
- Worktree de comparação: `/home/user/Documentos/wt-s2-baseline` (detached em 6eabdbd7; pode ser removida com `git worktree remove`).

## 7. Configuração final de produção

Ver `PLANO_ATIVACAO_S2.md` (variáveis, dimensionamento do Billing, critérios de interrupção, rollback). Resumo: polling `SENTINEL_CONTAS_ALLOWLIST=*` (o resto tem padrão no código); Billing `SENTINEL_CONCILIACAO_CONTAS=*`, intervalo 1 h, 300 chamadas/execução, 12/conta, 500 ms entre chamadas, execução até 7 min.

Nada foi alterado em produção: sem merge, deploy, flag ou escrita operacional.
