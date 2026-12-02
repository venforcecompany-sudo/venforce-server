# 12 — Revisão de segurança e arquitetura: componentes compactos (v2)

Revisão integral do diff da branch `feat/central-vendas-persistencia-componentes-v2`
contra `main` f5162f95, item a item do pedido de 26/11. Para cada item:
veredito, evidência e onde está no código.

## 1. Guia do diff para revisão independente

| commit | o quê | arquivos de produção |
|---|---|---|
| `feat(central-vendas): componentes compactos…` | formato v2: escrita por flag, leitura nos dois formatos | `centralVendasComponentesCompactos.js` (novo), `centralVendasRepository.js`, migration `20261126` |
| `perf(central-vendas): leitura compacta decodificada em JS…` | arrays crus em texto + ordem de grupos pelo banco + mescla em JS; guardas de escrita; PK `id` (Unificação); backup com literal de array | idem + retenção |
| `fix(resgate): …` | Resgate pela camada compartilhada (reuso + compactos) | `resgateLeituraRepository.js` |
| testes / ferramentas / docs | equivalência, bordas, restauração, benchmarks, validação real, rollout | `tests/`, `scripts/`, `sql/observabilidade/`, `docs/` |

Ordem sugerida de leitura:
1. `centralVendasComponentesCompactos.js`: `avaliarImport` → `montarLinhas` →
   `gravarCompactos` → `sqlCompactosCrus` / `sqlGrupos` / `gruposEmOrdem` /
   `mesclarComponentes` → `sqlUniao` (fallback);
2. `centralVendasRepository.consultarComponentes`;
3. `resgateLeituraRepository`;
4. retenção.

## 2. Itens revisados

| item | veredito | evidência |
|---|---|---|
| **Leitores SQL diretos incompatíveis** | resolvido para produção | varredura `grep -a` em `server/` e `Portal/`: todos os leitores de componentes passam por `consultarComponentes` / `carregarComponentesDosPedidos`. Restam só scripts pontuais: `sentinel-e0-paridade.js` (Sentinel, fora do escopo; lê só linhas antigas) e `sql/auditoria/…frete_pack.sql` (filtra imports anteriores a 28/10, portanto só linhas antigas). Os dois estão documentados |
| **Perda silenciosa de componentes** | protegido | escrita: `avaliarImport` (sem pedido, item sem linha, item de outro pedido, valor não numérico/NaN/∞, tipo/confiança inválidos → import inteiro em linhas); `montarLinhas` aborta se o pedido ou o item não tiver linha; `gravarCompactos` aborta se o INSERT gravar ≠ 1 linha por pedido. Leitura: `validarLinhaCompacta` (formato, dimensões), código NULL, texto ausente no dicionário e contagem da mescla → **erro** `COMPONENTES_COMPACTOS_CORROMPIDOS`, nunca omissão. Testes unitários + validador real (teste negativo: 1 centavo e 1 vínculo apagado detectados) |
| **Duplicação financeira** | protegido | mescla confere `saída = antigas + compactas`; Resgate usa `DISTINCT pedido_row_id`; C1 do validador (repetidos = 0); 392 verificações do teste de 5 modos |
| **Versionamento** | protegido | `formato = 1` com CHECK; regra de classificação M6 congelada (`REGRA_FORMATO_1`) e comparada ao ledger em teste; leitor recusa formato desconhecido |
| **Reuso** | compatível | o digest do reuso vem do objeto do motor, não do formato físico; pedido vinculado mantém o formato em que foi gravado; leitores mesclam. Teste `reuso_compacto` + validador em banco misto |
| **Integridade referencial** | ok, com 1 limite documentado | compactos: FK `pedido_row_id` → pedidos `ON DELETE CASCADE`, `UNIQUE` (1 por pedido). `item_row_ids` sem FK (array): consistência garantida na escrita (item do MESMO pedido) e conferida na leitura (grupo inexistente → caminho SQL). Itens só morrem com o pedido (CASCADE), então não há órfão |
| **Concorrência e atomicidade** | ok | compactos na MESMA transação de pedidos/itens (retry de 40P01 refaz do zero); dicionário em transação própria e curta, antes do import, ordem fixa, idempotente (texto sobrando é inofensivo) |
| **Retenção, backup, restauração** | ok | contagem e backup CSV levam compactos + dicionário (arrays como literal do PG, exatos); teste de restauração completa (CSV → banco → leitores idênticos); DELETE por CASCADE; trava S3 inalterada (fornecedor × referenciador do reuso: FK NO ACTION impede apagar o dono em uso; purge apaga tudo do cliente junto) |
| **Imports manuais** | ok | planilha sempre em linhas (`isEscritaCompactaHabilitada` exige `orders_api` + run); teste |
| **Rollback após a 1ª gravação compacta** | ok, com regra | flag off → próximos imports em linhas; compactos continuam lidos. **Proibido**: `DROP` das tabelas e publicar código anterior a esta branch (não leria os compactos). Doc 11 |
| **Unificação Clientes×Contas** | corrigido nesta revisão | a 1ª versão (PK `pedido_row_id`) viraria `CENTRAL_POLICY_DRIFT`; agora é PK `id` + `UNIQUE (pedido_row_id)`; validado rodando o teste de Unificação com a migration (sem drift; a tabela entra como filha preservada) |
| **Fórmulas financeiras** | inalteradas | nenhum arquivo de motor/serviço de cálculo no diff; mesmos resultados em todos os leitores |

## 3. Achados pré-existentes (não corrigidos; fora do escopo)

1. **Unificação já bloqueada em produção pelo reuso**: com a migration
   `20261111` (aplicada em 14/11), o planejador acusa `CENTRAL_POLICY_DRIFT`
   em `central_vendas_import_pedidos` (PK composta). Reproduzido com o código
   da `main`.
2. **Trava S3 global**: um vínculo em qualquer conta impede a retenção em
   todas (afeta a onda 3).
3. **Cliente 360 sem `ORDER BY` nos itens**: o SKU/título exibido por produto
   depende da ordem física. Unidades e faturamento são iguais; o rótulo pode
   variar com o reuso.
4. **Resgate, `vendasResumoConta.cobertura`**: ordena objetos `Date` como
   texto; pode devolver uma data de cobertura menor que a real.
5. **`buildPedidos` custa P×C**: filtra todos os componentes para cada pedido,
   cerca de 10 s para 3.000 pedidos no benchmark. Independe do armazenamento;
   indexar por `pedido_row_id` resolveria sem mudar fórmula.
6. **Toda leitura de período lê `imports.payload_json`** (`resolveImportsForRange`):
   no formato completo é o motorPayload inteiro, em TOAST. É candidato a
   ganho de leitura independente desta branch, e é a razão de o validador
   medir a Margem sem a seleção M4 (a `raiox_ro` não lê esse campo, de propósito).
7. **Escrita atual linha a linha** (1 INSERT por componente): já corrigido no
   caminho compacto (1 INSERT por import).

## 4. Bloqueadores restantes

| # | bloqueador | de quem | para |
|---|---|---|---|
| B1 | publicar esta branch (flags desligadas) **antes** de ligar o reuso: com a `main` atual, o Resgate perde os pedidos vinculados | revisão + merge + deploy [A] | R2 |
| B2 | decidir a ordem retenção (onda 3) × reuso (trava S3 global) | responsável | R2 |
| B3 | concessão de leitura de valores à `raiox_ro` (ou rodar a validação com outra role autorizada) | responsável / admin [A] | R1 (valores), C0 |
| B4 | reconfirmar o estado real (`rollout_estado`): nesta sessão não houve conexão ao banco | responsável [A: credencial] | R0 |
| B5 | migration 20261126 em produção | [A] | C1 |
| — | leituras filtradas por tipo +30–64% (Margem realizado, Resgate) | otimização futura; critério de latência no piloto | não bloqueia o piloto |

## 5. Veredito técnico

**GO para revisão independente e para a fase R (reuso), assim que B1 a B4
estiverem resolvidos.** **GO para a fase C (compactos) na mesma conta**
depois de R4 (7 noites verdes) e B5.
- **Contrato:** equivalência exata em todos os leitores, Resgate incluído,
  nos 5 modos e com formatos misturados.
- **Integridade:** falhas são explícitas; restauração do backup testada.
- **Armazenamento:** −77% nos componentes e −33% nas tabelas da Central sobre
  o reuso.
- **Escrita:** −59%.
- **Leitura:** a carga principal fica 18–28% mais rápida.

**Ainda NO-GO**: migrar o histórico, expandir para todas as contas sem passar
por C3/C4, e qualquer `DROP` depois da 1ª gravação compacta.

## 6. Revisão final (27/11) — estado para publicação

Revisão independente do trabalho de 26/11, com as correções locais.

Legenda:
- **I** implementado;
- **T** testado (unitário e PG local);
- **R** validado com dados reais;
- **P** pronto para produção.

| item | I | T | R | P | evidência | ação |
|---|---|---|---|---|---|---|
| B1 publicar a branch com flags desligadas | ✓ | ✓ | — | ✓ | 0 conflitos com `origin/main` (c129922e); nenhuma migration nova é aplicada no boot; flags desligadas ⇒ motor `deepEqual` e leitores iguais (5 modos, 392 verificações) | revisão, merge e deploy (seu) |
| B2 retenção (onda 3) × reuso | — | — | — | — | **decidido 27/11: retenção histórica adiada**; prioridade é parar o crescimento (reuso + compacto). Trava S3 intocada | nenhuma; não rodar retenção enquanto o reuso estiver ligado |
| B3 leitura de valores pela `raiox_ro` | ✓ | ✓ ciclo | — | — | concessão temporária autorizada 27/11; SQL conferido contra os privilégios reais de produção (a revogação devolve exatamente `pedidos(id, import_id)`); ciclo concede→revoga provado em PG local | aplicar como admin na janela de R1/C0 e revogar no mesmo dia |
| B4 estado real de produção | ✓ | ✓ | ✓ 27/11 | — | leitura de 27/11 (§7.1): tabela compacta ausente, vínculos do reuso presentes, banco 5,3 GB, componentes 2,5 GB; **sync noturno sem rodada da carteira desde 10/11** | religar o noturno é pré-requisito da fase R (achado, fora desta frente) |
| B5 migration 20261126 | ✓ | ✓ | — | ✓ | idempotente (aplicada 2× em PG local), transação com `lock_timeout` 5 s, manual (fora do boot), `CHECK formato IN (1,2)` | aplicar na fase C1 (doc 11) |
| Composição promocional no motor (flag) | ✓ | ✓ | — | ✓ desligada | formato 2; resultado, totais e pendências idênticos com a flag ligada | ligar só depois da validação real |
| Rebate comprovado (Discounts + Billing) | parcial | ✓ | ✓ 10 pedidos | — | §7.2: comissão da Central = `sale_fee` = Billing `net` em 10/10; rebate já incorporado; crédito comprovado 0; nenhuma diferença financeira. Coleta no sync ainda não existe (doc 13 §5.1) | conta complementar com multi-item, quantidade > 1 e Full antes de ligar a composição |
| Custo por variação (L1) | ✓ comparador | ✓ | ✓ | — | §7.3: conta piloto 587/587 itens iguais, ΔCMV 0; **nenhuma base ML de produção tem MLB com custos diferentes** (0 conflitos) | manter a regra; reavaliar só se uma base passar a ter custo por variação |
| Ads e Full na Central | ✓ | ✓ | ✓ caches | ✓ | caches reais conferidos (§7.4); estados consolidado/provisório/parcial/indisponível (doc 14 §5.1); Ads da janela das vendas por conta atrás de `CENTRAL_VENDAS_ADS_JANELA` (desligada) | ligar a flag na conta piloto junto com o noturno |
| Detalhamento do pedido (drawer) | ✓ | ✓ | — | ✓ | seções novas com as classes existentes; sem composição, o HTML é igual ao anterior | conferir 3 pedidos na tela depois do deploy |
| Desempenho | ✓ | ✓ medido | — | ✓ | `buildPedidos` 16,3 s → 53 ms (3 mil pedidos); seleção de imports 966 ms → 0,8 ms (45 imports de 3,9 MB); detalhe +2 leituras por chave + 14 ms de assinatura (20 mil linhas) | — |

Achados de precisão pré-existentes, medidos em produção em 27/11 (§7.5).
Nenhuma fórmula mudou:

- **Reembolso parcial**: lacuna REAL. Pedidos `partially_refunded` ficam no resultado com a receita cheia e o reembolso (gravado como `cancelamento_reembolso`) não é abatido. Out–nov: 32 pedidos com resultado em 13 contas, R$ 1.731,44 não abatidos. Decisão pendente: provar quem bancou o reembolso.
- **Imposto**: sem efeito hoje. Todas as linhas ML estão em fração entre 0,03 e 0,30 (ou 0); nenhum valor = 1 ou > 1.
- **Cupom do vendedor**: sem efeito na receita. O cupom está dentro de cheio → pago, e a receita já é o preço pago (2 casos reais).
- **Ajuste de plataforma (planilha)**: sem efeito hoje. Desde setembro só há imports da API; resíduo 0 em 59.186 pedidos.


## 7. Validação com dados reais (27/11)

Autorizada pelo responsável:
- conta piloto ML, identidade e elegibilidade conferidas: conta principal do cliente, seller presente, grant válido;
- até 25 chamadas ao ML, sem refresh, sem gravação no banco, parada em limite;
- sessão de banco forçada em READ ONLY (`default_transaction_read_only=on`).

Evidências brutas fora do repositório, que é público (backups locais do responsável).

### 7.1 Estado de produção (B4, só leitura)

| item | valor |
|---|---|
| banco | 5,3 GB de 10 GB |
| `central_vendas_componentes` / `_pedidos` / `_pedido_itens` | 2,5 GB / 0,9 GB / 0,9 GB |
| `central_vendas_pedido_componentes` (migration 20261126) | ausente, como esperado |
| `central_vendas_import_pedidos` (reuso, 20261111) | presente |
| imports publicados por dia | 62–71 contas/dia de 07 a 10/11; **1–5/dia desde 11/11** |
| `raiox_ro` | existe, READ ONLY, 8 s, 2 conexões, sem leitura de valores |

O sync noturno da carteira não roda desde 10/11. É pré-requisito para a fase R e para o Ads da janela, porque ambos dependem do noturno. O motivo fica fora desta frente.

### 7.2 Rebate, descontos e comissão

22 chamadas: 1 busca de 50 pedidos, para escolher a amostra sem gastar orçamento; 10 `/orders/{id}`; 1 Billing em lote; 10 Discounts. Nenhum 429.

| grupo (pedidos) | o que o ML mostrou | estado | Central × ML |
|---|---|---|---|
| cofinanciado ML (2) | comissão bruta 17,50, líquida 10,00, rebate 7,50; desconto 45,00 (vendedor 37,50, ML 7,50) | 1 CONCILIADO (crédito 0, rebate já incorporado); 1 PARCIAL por cashback, mesmos números | tarifa = `sale_fee` = `net` |
| desconto só do vendedor (3) | rebate 0, comissão bruta = líquida | CONCILIADO | igual |
| cupom (2) | cupom dentro de cheio → pago, todo do vendedor | PARCIAL (`cupom_nao_validado`) | igual |
| comissão com tarifa fixa (1) | 24% (preço abaixo do mínimo) | CONCILIADO | igual |
| cancelado com cupom (1) | sem cobranças de tarifa no Billing | PARCIAL | Central grava a tarifa do pedido; fora do resultado |
| controle (1) | cashback | PARCIAL | igual |

Conclusão:
- o rebate **já está incorporado** à comissão que a Central usa;
- somá-lo seria dupla contagem;
- não houve nenhum caso de diferença financeira (crédito comprovado = 0);
- a amostra não tem multi-item, quantidade > 1 nem Full. É preciso uma conta complementar.

### 7.3 Custo por variação (L1)

| medida | valor |
|---|---|
| base da conta piloto | 322 linhas, nenhuma com `id_model` ou SKU |
| itens comparados (60 dias) | 604: 587 iguais, 17 sem custo nas duas regras |
| ΔCMV | 0 |
| produção inteira: MLB com 2+ custos ou impostos diferentes na mesma base | **0** (39.290 linhas MLB) |

A regra "primeiro custo do MLB" não muda nenhum número hoje.

### 7.4 Ads e Full (caches reais)

Conta piloto, novembro:
- cache do Financeiro: R$ 766,32, consultado em 10/11 de manhã, ou seja, com parte do dia 10;
- sync noturno: R$ 747,56 até 09/11, mas só a soma do cliente em `ads_resumos_mensais`;
- nenhum cache de Full.

Pela regra corrigida, o cache de 10/11 é `incompativel` com vendas de 01 a 09/11. Por isso entrou o Ads da janela (doc 14 §4): com a flag, o mês aberto fica **parcial**, com Ads abatido como provisório e Full declarado como faltando.

### 7.5 Precisão: exemplos reais (sem mudança de fórmula)

Reembolso parcial: 3 pedidos reais de quantidade 1, valores em R$.

| receita | custo | frete | tarifa | imposto | resultado atual | reembolso | proposto | diferença |
|---|---|---|---|---|---|---|---|---|
| 1.056,23 | 549,00 | 79,35 | 72,73 | 0,00 | 355,15 | 31,69 | 323,46 | −31,69 |
| 176,48 | 108,00 | 26,35 | 21,18 | 13,24 | 7,71 | 12,35 | −4,64 | −12,35 |
| 39,00 | 17,07 | 8,95 | 4,37 | 3,90 | 4,71 | 1,95 | 2,76 | −1,95 |

Total de out–nov:
- resultado atual dos 32 pedidos: R$ 1.352,53;
- proposto: −R$ 378,91;
- 26 pedidos viram negativos.

Nenhum desses pedidos tem claim. Em produção não há `mp_payments` para provar quem bancou o reembolso. Proposta, a decidir:
1. abater o `cancelamento_reembolso` dos pedidos que ficam no resultado (`partially_refunded`), atrás de flag;
2. antes, validar 2–3 pedidos da conta com mais casos: payment/refund e Billing.

Isso exige autorização de chamadas nessa conta.

## 8. Revisão de publicação (27/11)

| verificação | resultado |
|---|---|
| compatibilidade com a `main` atual (`c129922e`) | merge sem conflito; nenhum arquivo em comum com o que a `main` mudou desde a base |
| suíte sobre o merge (branch + `main`) | unit: as mesmas 4 falhas da `main` pura (basesTiktok, designStudioWorkspace, meliAnunciosOrdenacaoGlobal, mlTokenService). Portal: as mesmas 7 da `main` pura (anuncios-meli ×4, financeiro-v3-shell, vf-admin-nav-restore, vf-ui) + 1 instável nas duas árvores (squads-config-redesign, `Invalid InterceptionId` do Chrome em 1/3 na `main` e 2/3 no merge) |
| PG local na branch | compactos 14, Ads/Full 13, 5 modos 392, validador de rebate 6, trava do reuso 25, isolamento do reuso 29, Raio-X 23 + 57, retenção 3 + 11 |
| flags novas, todas desligadas sem variável | `CENTRAL_VENDAS_COMPONENTES_COMPACTOS(_CONTAS)`, `CENTRAL_VENDAS_COMPOSICAO_PROMOCIONAL(_CONTAS)`, `CENTRAL_VENDAS_ADS_JANELA(_CONTAS)`; as do reuso já existiam e continuam desligadas |
| migration no boot | nenhuma: `index.js`, `schemaEnsure` e `central_vendas_schema.sql` sem diff; a 20261126 é manual (fase C1) |
| efeito financeiro com flags desligadas | nenhum nos números: motor `deepEqual` e leitores iguais (5 modos). Sempre ligado, só aditivo: índice do `buildPedidos`, seleção de imports sem `payload_json`, `resumo.baseCustos` (1 consulta por run), `composicaoFinanceira` no detalhe e o bloco de Ads/Full (informativo, fora do resultado oficial) |

**Rollback**
- **Do deploy (flags desligadas):** publicar de novo o commit anterior. Não há mudança de schema, e os dados novos são chaves JSON aditivas (`resumo.baseCustos`) que o código antigo ignora.
- **Depois de ligar o reuso:** só a flag (rollback R, doc 11).
- **Depois da 1ª gravação compacta:** só a flag (rollback C). **Nunca** voltar o código para antes desta branch e **nunca** dropar as tabelas.
- **Ads da janela:** só a flag. Os registros no run ficam inertes.

**GO:** merge e deploy com todas as flags desligadas.

**NO-GO, até nova evidência ou decisão:**
- ligar reuso ou compacto antes do noturno da carteira voltar e das noites R3/R4;
- ligar a composição antes da conta complementar (multi-item, quantidade > 1, Full);
- mudar a fórmula do reembolso parcial antes de provar quem bancou;
- rodar retenção com o reuso ligado.

## 9. Sync noturno parado e plano de religação (27/11)

**Causa (comprovada):**
- o agendador interno está desligado por configuração: o boot de 27/11 registra `[sync-scheduler] desabilitado (CENTRAL_VENDAS_NOTURNO_ENABLED != true)`;
- os eventos do serviço mostram 4 deploys por alteração de variável de ambiente em 10/11, entre 18:07 e 18:39 UTC;
- o último dia com rodada é 10/11: cerca de 70 runs por noite às 06:00 UTC até lá, zero runs sem usuário desde 11/11;
- não há trava presa, Render Cron nem fila travada. Os runs depois de 11/11 são todos manuais ("Atualizar dados").

**Por que não religar já:**
- sem reuso, cada noite regrava o mês inteiro de cada conta;
- a noite de 10/11 gravou cerca de 241 MB (65 imports, 16 mil pedidos até o dia 9);
- no fim do mês seriam cerca de 700–800 MB por noite, com 4,6 GB livres no disco de 10 GB.

**Mecanismo:**
- um único agendador, com trava global no banco e índice que impede 2 runs ativos da mesma conta e período;
- `CENTRAL_VENDAS_NOTURNO_CONTAS` (novo; vazio = carteira inteira) limita o noturno às contas do piloto. Lista inválida não roda nada.

**Plano coordenado com o reuso** (doc 11, fase R):

| passo | variáveis | critério para seguir |
|---|---|---|
| N0 | deploy deste código (flags iguais) | boot limpo, `[sync-scheduler] desabilitado` |
| N1 piloto (2–3 noites) | `CENTRAL_VENDAS_NOTURNO_ENABLED=true`, `CENTRAL_VENDAS_NOTURNO_CONTAS=<3 contas>`, `CENTRAL_VENDAS_SYNC_REUSO_PEDIDOS=true`, `CENTRAL_VENDAS_SYNC_REUSO_CONTAS=<as mesmas>` | runs só das contas do piloto, vínculos > 0 só nelas, bytes por noite ≈ pedidos novos ou alterados, telas iguais |
| N2 carteira | `CENTRAL_VENDAS_NOTURNO_CONTAS=` (vazio) e `…_REUSO_CONTAS=*` | crescimento diário ≈ pedidos novos; duração mediana ≤ 1,2× |
| C | compactos (fase C do doc 11), depois de 7 noites verdes | doc 11 |

**Rollback:**
- N1: desligar `CENTRAL_VENDAS_NOTURNO_ENABLED`;
- reuso: só a flag; os vínculos continuam legíveis;
- retenção: continua adiada.

## 10. Full na janela das vendas: desenho (não implementado)

- **De onde vem:** o Billing do Full já é lido pelo Financeiro (`financeiroFullService`), lançamento a lançamento, com `creation_date_time`. O cache, porém, guarda só a soma do mês.
- **Reuso sem duplicar:**
  - o mesmo `somarDoMes` agrega também por dia (`porDia` dentro de cada item de `componentes`, JSONB, sem mudança de schema; o Financeiro continua lendo `valor`);
  - a Central soma `porDia` de 01 a D quando a consulta é posterior ao fim do dia D (00:00 BRT) e marca o Full como `provisorio`;
  - para haver dado no mês corrente, o noturno chama o MESMO `obterFullDoFechamento` (mesmo cache) só para as contas com Full, uma vez por noite. O custo é a paginação do Billing, espaçada de ~14 s: ~30–45 s por conta.
- **Depende de:** mudança aditiva no serviço do Financeiro, que precisa de autorização própria.

## 11. Piloto de sync e armazenamento: variáveis, dependências e orçamento (27/11)

**Dependência confirmada no código publicado:**
- o reuso só acontece com a persistência enxuta ligada;
- a escrita reusa quando: enxuta ligada, import vigente com manifesto, reuso habilitado para a conta e tabela de vínculos presente;
- o vigente é o último import publicado da mesma conta, competência e fonte `orders_api`;
- sem manifesto no vigente não há reuso, e o import grava o mês inteiro (e passa a ter manifesto).

**Estado de produção em 27/11:**
- nenhum import tem manifesto, nem nas contas do piloto. O último import de cada uma está em formato completo, inclusive um sync manual feito hoje. Ou seja, a enxuta está desligada;
- a coleta de Payments do MP está desligada (o run registra `MP_PAYMENTS_COLETA_DESLIGADA`). Atenção: se a variável for removida, a coleta liga, porque ausente = ligada.

| variável | estado conhecido | papel | depende de |
|---|---|---|---|
| `CENTRAL_VENDAS_SYNC_PERSISTENCIA_ENXUTA` | desligada | manifesto por import; pré-requisito do reuso. **Global**, sem lista de contas | — |
| `CENTRAL_VENDAS_SYNC_REUSO_PEDIDOS` / `_CONTAS` | desligadas, 0 vínculos | reuso por conta | enxuta + manifesto no vigente |
| `CENTRAL_VENDAS_NOTURNO_CONTAS` | ausente (= todas) | limita o noturno às contas do piloto | — |
| `CENTRAL_VENDAS_NOTURNO_ENABLED` | ≠ true (boot) | liga o agendador | as três acima já configuradas |
| `CENTRAL_VENDAS_MP_PAYMENTS_COLETA_ENABLED` | `false` (efeito observado) | manter **false** | — |
| `SYNC_CENTRAL_CONCURRENCY` | desconhecido (padrão 3, máximo 10) | concorrência do noturno | — |
| compactos, composição, Ads da janela, Full noturno | desligadas | fases seguintes | doc 11 |

**Ordem de ativação:**
1. `PERSISTENCIA_ENXUTA=true`. Vale para todo sync, inclusive os manuais. Os leitores não mudam (5 modos, 392 verificações).
2. Preparação: um "Atualizar dados" em cada conta do piloto, ou a primeira noite. Grava o mês e cria o manifesto; ainda sem reuso.
3. `REUSO_PEDIDOS=true` e `REUSO_CONTAS=<piloto>`.
4. `NOTURNO_CONTAS=<piloto>` junto com `NOTURNO_ENABLED=true`, na mesma gravação. Nunca o agendador ligado sem a lista.

Toda gravação de variável reinicia o serviço e derruba runs em andamento. Fazer fora do horário do sync.

**Orçamento (medido em produção):**
- cerca de 15,7 KB por pedido: pedido 3,5 KB, item 3,2 KB, ~6 componentes de 1,5 KB;
- 4,6 GB livres de 10 GB;
- carteira: 73 contas, ~2.500 pedidos/dia, ~75 mil pedidos por mês cheio (≈ 1,2 GB por cópia do mês).

Piloto 21 + 41 + 248 (~67 pedidos/dia):

| cenário | por noite | 3 noites |
|---|---|---|
| preparação (sem manifesto ainda) | ~1,8 mil pedidos ≈ 28 MB | 28 MB uma vez |
| reuso funcionando (novos + alterados, 5–30% do mês) | 1–9 MB | ≤ 30 MB |
| reuso falhando (regrava o mês) | ≈ 28–33 MB | ≈ 100 MB |
| virada do mês (dias 2–5 reprocessam o mês anterior) | + mês anterior das contas do piloto (~32 MB sem reuso) | — |

**Expansão gradual** (cada onda: 3 noites e critérios medidos antes da próxima):

| onda | contas | pedidos/dia | preparação estimada |
|---|---|---|---|
| 1 | piloto (3) | ~67 | ~28 MB |
| 2 | +10 contas medianas (~14 pedidos/dia) | +~150 | ~60 MB |
| 3 | +~30 contas restantes, sem as 8 maiores | +~600 | ~250 MB |
| 4 | 7 das 8 maiores (75–235 pedidos/dia) | +~800 | ~350 MB |
| 5 | a maior (~490 pedidos/dia), sozinha | +~490 | ~210 MB |
| 6 | `*` nas listas | — | — |

A preparação de cada onda é mais barata no começo do mês (dias 6–10), porque o mês corrido é pequeno e o mês anterior já não é reprocessado.

**Critérios para passar de onda:**
- **armazenamento:** bytes por noite ≤ 1,5× o esperado; vínculos > 0 a partir da 2ª noite; `persistencia.gravados.pedidos` ≈ novos + alterados;
- **precisão:** totais do mês por conta iguais aos de antes da onda (validador da conta, com a concessão B3 na etapa autorizada);
- **cobertura:** todas as contas da onda `completed` + `complete`, sem `SYNC_DB_CONNECTION_LOST` novo;
- **desempenho:** duração mediana da rodada ≤ 1,2× e nenhum run acima do prazo da unidade.

**Rollback:**
- `NOTURNO_ENABLED=false` para a noite;
- tirar a conta de `REUSO_CONTAS`; os vínculos continuam legíveis;
- a enxuta pode ser desligada; os manifestos ficam inertes;
- retenção histórica continua adiada.

## 12. Execução do piloto: estado de 30/11, passos exatos e validação

**Produção em 30/11 (leitura):**
- banco com 5,34 GB, cerca de 4,6 GB livres. Disco de 10 GB sem autoscaling, plano 0.5c-1g, sem réplica nem HA;
- nenhuma variável mudou desde 27/11 (nenhum deploy por env). O scheduler segue desligado no boot;
- 0 manifestos, 0 vínculos, a tabela de vínculos existe e a tabela compacta não existe (migration 20261126 não aplicada);
- desde 27/11 houve só syncs manuais, todos completos, nenhum das contas 21 e 248.

**Linha de base do piloto (import publicado de nov):**

| conta | import | cobertura | pedidos | receita | LC |
|---|---|---|---|---|---|
| 21 | 5020 | 01–09/11 | 103 | 10.630,81 | 2.049,39 |
| 41 | 5124 | 01–27/11 | 245 | 14.874,02 | 3.398,79 |
| 248 | 5118 | 01–26/11 | 1.211 | 190.306,70 | 32.340,41 |

Na conta 21, o sync de preparação vai cobrir o mês inteiro, então os totais vão crescer por cobertura, não por erro. A comparação válida é entre o sync de preparação e o sync de reuso logo depois.

**Validador de paridade (SQL de leitura, mesma regra de status do motor):** reproduz os critérios C1 (pedidos lidos = `pedidosTotal`, sem repetição) e C2 (Σ componentes por tipo, relida = `resumo_json.totaisPorTipo`) do `central-vendas-validar-conta.js`. Em 30/11, na conta 41 (import 5124): 245 = 245 e os 6 tipos iguais ao centavo.

```sql
WITH ped AS (SELECT p.id, p.status FROM central_vendas_pedidos p WHERE p.import_id = :import
             UNION ALL SELECT v.pedido_row_id, p.status FROM central_vendas_import_pedidos v
               JOIN central_vendas_pedidos p ON p.id = v.pedido_row_id WHERE v.import_id = :import),
 soma AS (SELECT c.tipo, round(sum(c.valor), 2) v FROM central_vendas_componentes c JOIN ped ON ped.id = c.pedido_row_id
           WHERE lower(coalesce(ped.status, '')) !~ '(cancel|devolu|reembolso|problema|media)' GROUP BY 1)
SELECT (SELECT count(*) FROM ped) lidos, (SELECT count(DISTINCT id) FROM ped) distintos,
       (SELECT resumo_json->>'pedidosTotal' FROM central_vendas_imports WHERE id = :import) motor,
       (SELECT json_object_agg(tipo, v) FROM soma) relidos,
       (SELECT resumo_json->'totaisPorTipo' FROM central_vendas_imports WHERE id = :import) totais_motor;
```

Com os componentes compactos ligados, o C2 passa a valer pelo leitor da aplicação (`central-vendas-validar-conta.js`, no Shell), porque esta query só lê as linhas antigas.

**Passos (cada um com autorização própria; toda gravação reinicia o `venforce-server`, então fazer fora de 02:30–05:00 BRT):**

| passo | variáveis | verificação antes do próximo |
|---|---|---|
| P1 | `CENTRAL_VENDAS_SYNC_PERSISTENCIA_ENXUTA=true` | boot limpo; nenhum sync roda sozinho (scheduler desligado) |
| P2 | — "Atualizar dados" nas contas 21, 41 e 248 | 3 imports com `payload_json->>'formato' = 'cv_sync_manifesto_v1'`; C1/C2 iguais; bytes gravados ≈ 28 MB |
| P3 | `CENTRAL_VENDAS_SYNC_REUSO_PEDIDOS=true` e `CENTRAL_VENDAS_SYNC_REUSO_CONTAS=21,41,248` | — |
| P4 | — segundo "Atualizar dados" nas 3 contas | vínculos > 0; pedidos gravados ≈ novos e alterados; totais iguais aos do P2 (com os dias novos somados); C1/C2 iguais |
| P5 | `CENTRAL_VENDAS_NOTURNO_CONTAS=21,41,248` **e** `CENTRAL_VENDAS_NOTURNO_ENABLED=true`, na mesma gravação | 1ª noite: só 3 runs, completos; bytes da noite 1–9 MB; nenhuma outra conta tocada |
| P6 (opcional, junto do P5) | `CENTRAL_VENDAS_ADS_JANELA=true`, `CENTRAL_VENDAS_ADS_JANELA_CONTAS=21,41,248`, `CENTRAL_VENDAS_FULL_NOTURNO=true`, `CENTRAL_VENDAS_FULL_NOTURNO_CONTAS=248` | `adsDaJanela` no run com a mesma janela; `porDia` no cache Full da 248; soma dos dias = total do mês consultado |
| P7 (depois de 3 noites limpas) | migration 20261126 + `CENTRAL_VENDAS_COMPONENTES_COMPACTOS=true`, `_CONTAS=41` | paridade compacta (`central-vendas-componentes-paridade.js`) e validador da conta pelo Shell |
| P8 | `CENTRAL_VENDAS_COMPOSICAO_PROMOCIONAL=true` e `CENTRAL_VENDAS_COMPOSICAO_COLETA=true`, ambas com `_CONTAS=41` | chamadas ≤ orçamento da conta (teto 250); nenhum 429; estados da Central = os do Sentinel nos pedidos em comum |

Manter `CENTRAL_VENDAS_MP_PAYMENTS_COLETA_ENABLED=false` (ausente = ligada).

**Coleta de Discounts/Billing (E8) no piloto:**
- cada pedido novo custa ~1 chamada de `/discounts` mais 1/60 de Billing; o pedido já coletado custa 0 (carry-over);
- na conta 41, os descontos que o Sentinel já guardou cobrem 155 pedidos sem chamada nova;
- (revisto em 30/11, doc 13 §5.2) o orçamento é por prioridade e volume: na 248, ~220 chamadas por noite mantêm os novos em dia e drenam o acumulado de nov em ~7 noites. O que ainda não foi coletado fica `NAO_VERIFICADO`, sem efeito no resultado;
- armazenamento: ~1 KB por pedido no payload, cerca de 2 MB por mês nas 3 contas.

**Backup e rollback:**
- o MCP do Render não lista backups; o plano pago do Postgres tem recuperação gerenciada pelo Render, a conferir na aba Recovery do painel antes do P7 (a única etapa com migration);
- P1–P6 e P8 só mudam variáveis e são revertidos desligando-as. Os leitores entendem manifesto, vínculo e evidência em qualquer combinação (392 + 29 + 25 verificações PG);
- P7: antes de gravar no formato compacto, o rollback é o DROP das duas tabelas novas; depois, só desligar a flag (os leitores entendem os dois formatos).

## 13. Execução do piloto em 30/11 (contas 21, 41 e 248)

**Como os syncs foram disparados sem shell nem clique manual:** o scheduler interno roda a MESMA rodada do job noturno (`executarRodadaNoturna`), e `CENTRAL_VENDAS_NOTURNO_CONTAS=21,41,248` limita a rodada às contas piloto. Com `CENTRAL_VENDAS_NOTURNO_HORA` alguns minutos à frente do boot, cada gravação de variável vira um sync de preparação ou de prova, sem tocar as demais contas. Depois da prova, a hora volta para 03:00.

**P1+P2, 14:20 BRT (runs 3797–3799, janela 01–29/11):**
- 3 runs completos em 61 s; 87 contas ignoradas pelo filtro do piloto e nenhuma outra tocada;
- os 3 imports em `cv_sync_manifesto_v1` (5128, 5129, 5130): C1 (lidos = `pedidosTotal`, sem repetição) e C2 (7 tipos de componente) iguais ao centavo;
- armazenamento das linhas próprias: ~1,0 MB (21, 379 pedidos), ~3,4 MB (248, 1.348 pedidos) e ~0,6 MB (41, 255 pedidos). São ~5 MB no total, contra a estimativa de 28 MB; o banco seguiu em 5,34 GB;
- Ads por cliente na janela 01–29/11 = valor gravado no Financeiro (`ads_resumos_mensais`) pelo mesmo run, ao centavo nas 3 contas. Cada cliente tem uma conta, então Ads da conta = Ads do cliente.

**Virada de mês (não confundir com falha de reuso):**
- 01/12, 03:00: o período é só nov completo (01–30). O reuso compara com o import de 01–29 e grava só os pedidos de 30/11 e os alterados;
- 02/12 a 05/12: entra a competência 2026-12. É o primeiro import do mês, sem manifesto anterior, e grava todos os pedidos de dezembro. Isso é esperado. O reuso de dezembro aparece a partir do segundo dia.

**Ads e Full na janela, 14:55 BRT (env de 30/11: `ADS_JANELA` 21,41,248 e `FULL_NOTURNO` 41,248):**
- **Ads:** `adsDaJanela` foi gravado nos runs 3797–3799 com a janela do run (01–29/11) e os mesmos valores do Financeiro;
- **Full 248:** R$ 151,65. A soma do `porDia` é igual ao total do mês e à soma dos grupos; o valor está provisório (`definitivo=false`);
- **Full 41:** o cache tem R$ 2,01, com `porDia` fechando no total. A atualização noturna recebeu 429 (embrulhado em 400) no `/monthly/periods`. Desde então, o Full respeita e registra a pausa global `billing_429`.

## 14. Critérios objetivos de expansão do sync noturno (do piloto para a carteira)

**Medido no piloto (30/11):**
- **armazenamento:** ~2,55 KB por pedido em linhas próprias (pedido + itens + componentes, sem índices), igual nas 3 contas (21: 2,59; 41: 2,53; 248: 2,54);
- **reuso:** com ele, a noite grava só os pedidos novos e os alterados (41: 2 de 257, em 5 s);
- **duração:** ~30 ms por pedido, dominado pelo frete (Shipments). As 3 contas levaram 61 s.

**Contas elegíveis para o noturno (30/11, mesma regra de `classificarContas`):**

| contas | situação |
|---|---|
| 162 | cadastradas |
| 75 | elegíveis: ML, cliente e conta ativos, seller conectado |
| 65 | outro marketplace |
| 13 | conta inativa |
| 7 | ML sem conexão |
| 2 | cliente inativo |

Das 75 elegíveis, 69 têm import de out (53.335 pedidos) e 6 são novas, sem out (51, 246, 248, 253, 255, 257). A primeira projeção falava em 72 contas porque contou os imports de out, incluindo 3 contas hoje inativas.

**Projeção para a carteira** (75 contas elegíveis, 53.335 pedidos em out/2026; maior conta 3.501, mediana 339):
- **sem reuso:** o mês inteiro é regravado toda noite, ~138 MB por noite no fim do mês (a causa do crescimento de nov);
- **com reuso:** ~1.750 pedidos novos por dia + alterados ⇒ ~5–7 MB por noite, mais os índices. São ~150–200 MB por mês de crescimento real, e o banco tem ~4,6 GB livres;
- **duração:** ~27 min por noite com concorrência 1 (a leitura do ML não muda com o reuso: o frete é relido). Cabe na janela que começa às 03:00.

**Fases:**

| fase | contas | volume (out) |
|---|---|---|
| G0 | 21, 41, 248 (piloto) | 1.982 pedidos (01–29/11) |
| G1 | as 8 maiores: 98, 31, 81, 25, 66, 30, 35, 16 | 22.641 (42%) |
| G2 | `*` (as 75 elegíveis) | 53.335 |

A expansão de G0 para G1 e de G1 para G2 pede a autorização do usuário. O que se exige é evidência, não espera: com os critérios atendidos, avança-se no dia seguinte.

**Critérios para avançar de fase (todos, nas contas da fase):**
1. **Estabilidade:** 2 noites seguidas com todos os runs `completed` (0 `failed`, 0 `partial` sem causa conhecida), e uma delas mudando de competência. Para G0: 01/12 (nov completo) e 02/12 (primeiro import de dezembro).
2. **Paridade:** C1 e C2 exatos (SQL do §12) em todos os imports publicados da fase.
3. **Reuso:** numa noite sem troca de competência, linhas próprias gravadas ≤ novos + alterados (`diff`), vinculados ≥ 90% dos pedidos do import anterior e `removidos` = 0, ou explicados por cancelamento.
4. **Armazenamento:** crescimento da noite ≤ 2 × (pedidos gravados × 2,6 KB) e banco com mais de 3 GB livres.
5. **Banco e API:**
   - sem crash-recovery do PG (`stats_reset` inalterado);
   - pool sem `waiting` no boot;
   - nenhum pico de 5xx;
   - pausa `billing_429` registrada pela Central no máximo uma vez, e recuperada na noite seguinte.
6. **Duração:** cada unidade em menos de 10 min e a rodada em menos de 45 min.

**Rollback por fase:**
- voltar `CENTRAL_VENDAS_NOTURNO_CONTAS` à lista anterior, ou desligar `CENTRAL_VENDAS_NOTURNO_ENABLED`;
- `CENTRAL_VENDAS_SYNC_REUSO_PEDIDOS=false` volta a regravar o mês sem perder nada: os leitores entendem vínculo e linha própria.

Nenhum dado histórico é apagado.

**Componentes compactos (P7, depois do reuso comprovado nas 3 contas e do backup confirmado):** migration 20261126 (só cria 2 tabelas vazias; `lock_timeout` de 5 s), e em seguida `CENTRAL_VENDAS_COMPONENTES_COMPACTOS=true` com `_CONTAS=41`. A validação mede:
- **paridade:** Σ por tipo relida dos arrays = `totaisPorTipo`;
- **armazenamento:** bytes por pedido, formato antigo × compacto;
- **desempenho:** `totalMs` do log de leitura da Central, antes e depois, para a conta 41.

**Variáveis exatas de cada fase** (uma gravação por fase, fora de 02:30–05:00; `HORA` fica em 03:00):
- **G1:**
  ```
  CENTRAL_VENDAS_NOTURNO_CONTAS=21,41,248,98,31,81,25,66,30,35,16
  CENTRAL_VENDAS_SYNC_REUSO_CONTAS=21,41,248,98,31,81,25,66,30,35,16
  CENTRAL_VENDAS_ADS_JANELA_CONTAS=21,41,248,98,31,81,25,66,30,35,16
  CENTRAL_VENDAS_FULL_NOTURNO_CONTAS=*
  ```
  `*` no Full = só as contas da rodada com histórico de Full, com teto de 10 por rodada em rodízio e respeitando a pausa `billing_429`. Na primeira noite de cada conta nova não há manifesto anterior, então o mês é gravado inteiro: ~58 MB para as 8 contas. O reuso aparece a partir da segunda noite.
- **G2:** as mesmas quatro variáveis com `*`.
- **Coleta de Discounts/Billing:** segue por conta (`_CONTAS`). Ela entra numa conta da fase depois que o reuso daquela conta estiver comprovado, porque a primeira coleta regrava o pedido uma vez para guardar a evidência.

## 15. Noturnos de 01/12 e 02/12, avanço para G1 e correções (02/12)

**G0 (21, 41 e 248), critérios do §14 atendidos:**

| critério | evidência |
|---|---|
| estabilidade | 01/12: 3/3 `completed` (73 s). 02/12: 6/6 `completed` (nov e primeiro import de dez, 57 s). 0 `failed` |
| paridade | C1 e C2 exatos nos imports 5132, 5133, 5138, 5148, 5149 e 5150 |
| reuso | 248 em 01/12 (import 5138): 75 próprios + 1.333 vinculados, ou seja, 98,9% do import anterior. 21: 378 vinculados (5133). 41: 256 vinculados (5132) |
| armazenamento | banco estável em ~5.350 MB, com o espaço livre das ondas de retenção reaproveitado |
| banco e API | sem crash-recovery (postmaster desde 10/11); pool sem `waiting`; um único 502, o do deploy |
| duração | rodada em menos de 2 min |

**Rate limit do Full, corrigido no #451:**
- o `/monthly/periods` tem limite próprio. Dá 429 de dia (contas 12, 65, 86 e 90) e, de noite, na 41, logo depois do Full da 248;
- a pausa global `billing_429` que o Full gravava parava a coleta de Discounts/Billing da mesma rodada;
- agora o Full grava `billing_periods_429` e respeita as duas pausas. A coleta e o Sentinel seguem só com `billing_429`.

**G1 aplicado em 02/12** (variáveis do §14), com a preparação feita à tarde em vez de esperar a noite:
- rodada das 12:27: 22 unidades (nov completo + dez 01..01), 0 falhas, 11 min 48 s, pool sem `waiting`;
- G0 reaproveitado (nenhum run novo). O Full da 41 atualizou;
- C1 exato em todos os imports publicados de G1;
- C2 exato. Nas contas 35, 30 e 31, sem base de custos, `custo_produto` e `imposto_interno` ficam NULL nas linhas e 0 no motor, e o pedido aparece como cálculo incompleto, sem custo inventado.

**Completude de contas grandes (#452, #453 e #454):**
- **origem:** as contas 25 e 66 nunca tinham publicado um mês completo. Em nov, a Orders API informou 6.541 e 18.118 pedidos, e o teto de 100 páginas × 50 truncava a busca;
- **#452, fatiamento por dia:** com total acima de 5.000, o período é dividido ao meio por dia, recursivamente, e cada fatia é conferida contra o próprio `paging.total`. Teto global de memória `CENTRAL_VENDAS_ORDERS_MAX_TOTAL` (padrão 30.000);
- **#453, releitura:** se faltaram até 5 pedidos (ou 1%), a janela é relida uma vez e as leituras são unidas por `order.id`. É o deslocamento de offset num conjunto vivo: 2.333/2.334 na 16, que fechou na releitura;
- **#454, releitura em `date_desc`:** a 25 ficou em 6.540/6.541 duas vezes. O pulo é determinístico (empate de `date_created` na fronteira de página), e inverter a ordem muda as fronteiras;
- **resultado:** as 11 contas de G1 estão publicadas em nov e dez. A rodada das 13:40 fechou 22/22 `completed` em 4 min 56 s, com a 25 em 6.541/6.541. Paridade: C1 exato, e C2 exato nos 7 tipos do resultado. Na 25 (66 e 16 idem) aparecem também 3 tipos informativos da composição (`comissao_bruta` 904,01, `rebate_marketplace` 185,86 em 105 pedidos e `preco_cheio`), fora do `totaisPorTipo`: não entram no resultado e o rebate não é somado de novo.

**Volume real × projeção:** a projeção do §14 usou imports parciais de out. A 66 tem ~18 mil pedidos por mês e a 25 ~6,5 mil, contra 2.650 e 3.013 nos imports parciais. A 66 levou ~10 min (15.534 envios). O critério "unidade < 10 min" do §14 vale por mês completo de contas comuns. Com reuso, a noite da 66 relê os pedidos, mas grava só os novos e os alterados.

**Coleta de Discounts/Billing e composição promocional:**
- ligadas em 02/12 para as 11 contas de G1 (`_CONTAS`), com orçamento adaptativo (teto de 250 por conta), carry-over, descontos do Sentinel e pausa `billing_429`;
- primeira medida, conta 25: 3 lotes de Billing (120 pedidos) e depois 429. A pausa global de 30 min foi registrada, como projetado;
- a capacidade real do Billing por pedido é menor que o orçamento. O espaçamento passou de 300 ms para 1.500 ms (`CENTRAL_VENDAS_COMPOSICAO_COLETA_INTERVALO_MS`; o Sentinel usa 1.000 ms);
- a fila drena por prioridade, noite a noite. O que ainda não foi coletado fica `NAO_VERIFICADO`, sem efeito no resultado.

**Evidência financeira adicional (conta 10, pedido 2000019795773476):**
- o `packId` gravado é 2000016276713299, a venda que o ML mostra, e o envio é 48639804491;
- componentes: receita 324,85; tarifa −14,29; frete −25,55; CMV −245,00; impostos −41,74. LC −1,73 e MC −0,53%, iguais ao ML ao centavo;
- a tarifa gravada é a comissão líquida: 34,11 bruta − 19,82 de rebate = 14,29. O rebate já está nela e não é somado de novo;
- o Sentinel não tem evidência desse pedido (a conta 10 não está na conciliação). A composição vai explicar a bruta, o rebate e a líquida quando a coleta cobrir a conta (G2).

**Critérios que faltam para G2** (77 elegíveis em 02/12: duas contas ML foram conectadas desde 30/11):
- uma noite de G1 com reuso: o noturno de 03/12, 03:00, relê dez 01..02 e deve vincular o import de dez 01..01 de cada conta nova (vinculados ≥ 90%, C1/C2 exatos);
- duração da noite com reuso dentro do §14.

Com isso, aplicar as variáveis de G2 (§14) fora de 02:30–05:00.
