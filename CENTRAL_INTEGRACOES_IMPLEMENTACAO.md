# Central de Integrações: implementação integrada

Tela única para acompanhar as conexões de marketplace por conta, agora com backend real. Desligada por padrão: só aparece com `CENTRAL_INTEGRACOES_ENABLED=true` no servidor.

O desenho da tela está em `CENTRAL_INTEGRACOES_FRONTEND.md`. Este arquivo não traz nomes, IDs nem contagens de clientes, porque o repositório é público.

## Como homologar localmente

Precisa de um PostgreSQL local. O banco é recriado a cada início e o nome precisa começar com `vf_central_integracoes_homolog_`; qualquer outro endereço ou nome é recusado.

```bash
CENTRAL_INTEGRACOES_HOMOLOG_DATABASE_URL=postgres://USUARIO@127.0.0.1:PORTA/vf_central_integracoes_homolog_1 \
node server/tests/apoio/centralIntegracoesHomologacao.cjs
```

Abra `http://127.0.0.1:4620/`. A página inicial permite escolher quem entra (admin, gestores, pessoa sem carteira, seller), simular o lojista e derrubar a API ou a flag. A API responde na mesma porta.

| Real | Sintético |
|---|---|
| Autenticação, rotas, serviço, consultas SQL, jornada Shopee, página publicada em `Portal/` | Banco, contas, pessoas e respostas do marketplace |

O servidor local escuta só em 127.0.0.1, não inicia worker nem cron, e a política de conteúdo impede o navegador de chamar a API de produção. Fica em `server/tests/apoio/`, fora do servidor e do pacote da página.

## Arquitetura

```
Portal/vf-shell.js ── GET /integracoes/config ── mostra ou esconde o item de menu
frontend-react (página) ── services/integracoes/index.js ── /integracoes/*
server/routes/centralIntegracoesRoutes.js
  └ services/integracoesCentral/
      service.js       carteira, permissões e ações
      repositorio.js   3 consultas para a lista inteira
      montagem.js      linha do banco → conta, sem segredos
      saude.js         matriz de saúde
      pendencias.js    fila de trabalho
      historico.js     linha do tempo do que foi registrado
      capacidades.js   aplicativo → função do Portal
      filtros.js, formato.js
```

As regras ficam só no servidor. A página recebe cada conta já classificada e filtra o conjunto que o servidor autorizou.

### Endpoints novos

| Rota | Quem |
|---|---|
| `GET /integracoes/config` | Qualquer pessoa logada; diz se a tela está liberada para ela |
| `GET /integracoes/contas`, `/contas/:id`, `/contas/:id/historico`, `/pendencias`, `/resumo`, `/historico` | Admin e gestor, cada um no seu recorte |
| `POST /integracoes/contas/:id/loja/validar`, `/solicitacao` | Admin e gestor |
| `POST /integracoes/contas/:id/autorizacao`, `/autorizacao/revogar`, `/identidade/confirmar`, `/apps/:app/renovar` | Só admin |

### Reutilizado, sem alteração

- Escopo de carteira do Painel de Contas (`resolverEscopoPainel`)
- Jornada unificada da Shopee: gerar, revogar e todas as travas de loja
- Renovação manual da Shopee, com a coordenação que já existe entre workers
- Link fixo por conta do Mercado Livre (`/ml/conectar-conta/:id`)
- `activity_logs` para auditoria

Nenhum worker, criptografia, regra de identidade ou serviço financeiro foi modificado. As telas administrativas atuais continuam iguais.

## Permissões

| | Admin | Gestor | Pessoa interna sem Squad | Seller e demais papéis |
|---|---|---|---|---|
| Ver contas | Todas | Só da carteira | Lista vazia, com explicação | 403 |
| Diagnóstico e última tentativa | Sim | Não | – | – |
| Loja de um acesso concedido por outra conta | Sim | Só "outra loja" | – | – |
| Pedir autorização | – | Sim | – | – |
| Gerar ou cancelar link, renovar, confirmar loja | Sim | 403 | 403 | 403 |

"Gestor" é qualquer pessoa interna com Squad ativo, a mesma regra do Painel de Contas. O papel e a carteira são lidos do banco a cada chamada; nada vindo do navegador é aceito como prova. Conta fora da carteira e conta inexistente dão a mesma resposta.

## Regras de saúde

Quatro respostas separadas:

| Eixo | Pergunta |
|---|---|
| Saúde técnica | Os acessos concedidos funcionam? |
| Identidade | Há registro de que a loja é a desta conta? |
| Permissões | Quantas autorizações esperadas existem? |
| Operação | Quais funções do Portal conseguem trabalhar? |

- **Primeira renovação ainda não devida** não é erro.
- **Estar na janela de renovação** não é problema. Vira atraso só depois que o ciclo previsto passou.
- **Loja da conta igual à do acesso** prova consistência técnica, não identidade. A identidade só é "verificada" com Shop ID informado antes da autorização, confirmação registrada ou correção de vínculo; vale o registro mais recente.
- **Conta antiga sem registro** fica "não verificada", em tom neutro.
- **Autorização recusada** não prova que o vínculo está errado; aparece como tentativa, com a loja esperada e a recebida.
- **Função desconhecida** continua "não verificada".

Resumo excludente, nesta ordem: conflito de identidade, aguardando autorização, desconectada, com restrições, operacional.

## De onde vem cada informação

| Informação | Fonte |
|---|---|
| Conta, cliente, Squad | `cliente_contas`, `clientes`, `squads` |
| Gestor | `cliente_responsaveis`; vazio quando ninguém foi definido |
| Loja vinculada | `cliente_contas.external_account_id` |
| Nome da loja | Mercado Livre: apelido gravado na conta. Shopee: não existe |
| Acessos e última renovação | `shopee_grants`, `ml_grants`, sem ler tokens |
| Próxima renovação | Estimada pelo vencimento e pelo ciclo do worker |
| Link em andamento | `shopee_autorizacao_jornadas` e etapas |
| Recusas, pedidos e confirmações | `activity_logs` |

## Banco de dados

Nenhuma migration, tabela, coluna ou índice novo. Pedidos do gestor e confirmações de loja são gravados em `activity_logs`, assim como cada ação administrativa, com pessoa, conta, horário e resultado, sem o link nem segredos.

## Testes

| Verificação | Resultado |
|---|---|
| Regras de saúde e pendências (`centralIntegracoesRegras.test.js`) | 24/24 |
| API com autenticação e PostgreSQL reais (`centralIntegracoes.postgres.cjs`) | 25/25 |
| Autorização, isolamento e renovação da Shopee e grants do ML já existentes (6 arquivos) | Todos passam |
| `frontend-react` completo | 1.106/1.106 |
| Menu do Portal (12 arquivos) | 11 passam; ver abaixo |
| Navegador: filtros, painel, pendências, falhas, autorização, perfis, flag | 46/46 |
| Navegador: 4 resoluções, sem rolagem lateral nem conteúdo cortado | 56/56 |
| Erros de console e chamadas externas | Nenhum; só o Google Fonts |

- `ui-ux-wave1-convergence.test.js` **já falhava na versão base**: não conhece três consultas do menu. A consulta nova (`/integracoes/config`) entrou na mesma lista.
- O total do `frontend-react` caiu em relação à v1 porque as regras, e os testes delas, foram para o servidor.
- A suíte completa do servidor não foi executada, só os arquivos ligados a esta mudança.
- Os roteiros de navegador são avulsos e não estão no repositório.

## Comparação com as telas administrativas

Feita com o banco real em transação somente leitura, sem servidor, worker nem chamada a marketplace.

- **Mercado Livre:** nenhuma diferença.
- **Shopee:** uma única diferença entre todos os aplicativos comparados, e nela a Central está certa. O acesso foi desligado pelo lojista na Shopee (`shop_no_linked`); a jornada unificada ainda o trata como renovável.
- **Carteiras reais:** nenhuma pessoa recebeu conta de fora do seu recorte.

## Desempenho

- Lista inteira: 3 consultas, sem repetição por conta, com cerca de 15 ms de execução no banco.
- Tempo total medido da máquina local contra o banco remoto: 1,3 a 1,9 s, quase tudo latência de rede. No servidor, ao lado do banco, deve ser bem menor; **ainda não foi medido lá**.
- Resposta da lista com o volume real: cerca de 370 KB sem compressão.
- Histórico geral: 3,7 s pela mesma conexão remota; só é lido quando alguém abre.
- Abrir, filtrar ou atualizar a tela nunca consulta marketplace nem renova acesso. Não há consulta periódica, exceto uma conta a cada 20 s com o passo "Envio" aberto.

## Segurança

- Nenhuma resposta traz token, token cifrado, hash de jornada, `state`, partner key ou client secret. Um teste procura esses nomes em todas as leituras.
- O link gerado vai só para o admin que o pediu, não é gravado no navegador e não pode ser reaberto.
- Substituir um link ativo exige confirmação explícita, conferida também no servidor.
- Conta Shopee sem loja exige Shop ID validado antes do link. Conta vinculada não troca de loja.
- Com divergência de identidade, gerar link é bloqueado no servidor.
- Se a API falha, a tela mostra a falha. Não há dado de reserva; o pacote publicado foi conferido.

## Limitações

1. **Loja desligada na Shopee:** o link unificado não pede esse acesso de novo. A Central avisa e aponta o link individual em `shopee-admin.html`. A correção é incluir `shop_no_linked` na lista de erros que exigem nova autorização, em `shopeeAutorizacaoJornada.js`. Não foi feita por alterar o mecanismo de autorização.
2. **Renovação forçada:** só Shopee. O Mercado Livre não tem equivalente seguro por conta.
3. **Mercado Livre:** o link é fixo e público por conta; o servidor não registra quando foi enviado ou aberto.
4. **Aviso ao admin:** o pedido do gestor aparece na conta, mas o Portal não envia notificação.
5. **Histórico:** só o que foi registrado. Das renovações, apenas a última.
6. **Correção de vínculo entre contas:** continua sendo procedimento técnico, fora da tela.
7. **Celular:** o menu compartilhado do Portal ocupa boa parte da primeira tela. Não foi alterado.

## Ativação

1. Publicar servidor e Portal com a flag ausente. Nada muda para ninguém.
2. Confirmar que o menu não mudou e que `GET /integracoes/contas` responde 404 com login.
3. Definir `CENTRAL_INTEGRACOES_ENABLED=true` e reiniciar a API. A flag vale para todos os perfis ao mesmo tempo.
4. Antes de divulgar: entrar como admin e como dois gestores de Squads diferentes, conferir as carteiras e medir o tempo da lista.
5. Conferir a identidade das contas "não verificadas" com os sellers. A Central mostra a lista; não decide.

**Rollback:** remover a variável e reiniciar a API. O menu some e as rotas voltam a 404. Não há dado a desfazer.

## Capturas

Em `docs/central-integracoes/screenshots/`, só com dados sintéticos, em `1366x768`, `1440x900`, `1920x1080` e `390x844`:

`01-principal`, `02-pendencias`, `03-drawer-saudavel`, `04-drawer-conflito`, `05-autorizacao`, `06-gestor`, `07-tema-escuro`, `08-autorizacao-envio`, `09-cliente-ativo`
