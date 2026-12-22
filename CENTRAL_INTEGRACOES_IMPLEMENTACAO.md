# Central de Integrações: implementação integrada

Tela única para acompanhar as conexões de marketplace por conta, agora com backend real. Desligada por padrão: só aparece com `CENTRAL_INTEGRACOES_ENABLED=true` no servidor.

O desenho da tela está em `CENTRAL_INTEGRACOES_FRONTEND.md`. Este arquivo não traz nomes, IDs nem contagens de clientes, porque o repositório é público.

## Como homologar localmente

Precisa de um PostgreSQL local. O banco é recriado a cada início e o nome precisa começar com `vf_central_integracoes_homolog_`; qualquer outro endereço ou nome é recusado.

```bash
CENTRAL_INTEGRACOES_HOMOLOG_DATABASE_URL=postgres://USUARIO@127.0.0.1:PORTA/vf_central_integracoes_homolog_1 \
node server/tests/apoio/centralIntegracoesHomologacao.cjs
```

Abra `http://127.0.0.1:4620/`. A página inicial permite escolher quem entra (admin, gestores, pessoa sem carteira, seller), abrir a Central ou Clientes e Contas, simular o lojista e derrubar a API ou a flag. A API responde na mesma porta.

| Real | Sintético |
|---|---|
| Autenticação, rotas da Central, rotas de contas (`clienteContasRoutes`) e de Squads, cadastro de cliente pelo mesmo serviço do servidor, jornada Shopee, páginas publicadas em `Portal/` | Banco, contas, bases, pessoas, a Shopee e o Mercado Livre (a página de conexão do ML é local) |

`GET/POST /clientes` moram dentro de `server/index.js`; a homologação repete a mesma regra chamando os mesmos serviços (`squadsAtivosDeClientes`, `criarClienteComSquad`).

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
| `GET /integracoes/estados` | Admin e gestor: estado resumido por conta para Clientes e Contas, no mesmo recorte e com a mesma régua da lista |
| `GET /integracoes/contas`, `/contas/:id`, `/contas/:id/historico`, `/pendencias`, `/resumo`, `/historico` | Admin e gestor, cada um no seu recorte |
| `POST /integracoes/contas/:id/loja/validar`, `/solicitacao` | Admin e gestor |
| `POST /integracoes/contas/:id/autorizacao` | Admin e gestor da carteira (ver Permissões) |
| `POST /integracoes/contas/:id/autorizacao/revogar`, `/identidade/confirmar`, `/apps/:app/renovar` | Só admin |

### Reutilizado, sem alteração

- Escopo de carteira do Painel de Contas (`resolverEscopoPainel`)
- Jornada unificada da Shopee: gerar, revogar e todas as travas de loja
- Renovação manual da Shopee, com a coordenação que já existe entre workers
- Link fixo por conta do Mercado Livre (`/ml/conectar-conta/:id`)
- `activity_logs` para auditoria

Nenhum worker, criptografia, regra de identidade ou serviço financeiro foi modificado. As telas administrativas atuais continuam iguais.

## Integração com Clientes e Contas

Clientes e Contas continua sendo o cadastro. A Central cuida das conexões. `shopee-admin.html` segue como contingência.

- **Uma leitura para a tela toda:** `GET /integracoes/config` e, se liberada, `GET /integracoes/estados` (as mesmas 3 consultas da lista). Nenhuma chamada por conta, nenhum marketplace, nenhuma renovação. É lida de novo ao voltar para a aba e depois de cada ação.
- **Sem regra duplicada:** o estado, o progresso (por exemplo 2/3) e a pendência vêm prontos do servidor (`estadoCadastro.js`, sobre a mesma análise da Central). O Portal só junta isso com o diagnóstico de cadastro que já existia: base, status, grant do ML.
- **Estados:** conectada; conectada, identidade não confirmada; parcialmente conectada; aguardando autorização; sem conexão; autorização revogada; falha de conexão; conflito de identidade; desativada; informação indisponível.
- **Planilha separada da API:** Shopee sem acesso continua operando por planilha. O cartão diz "Opera por planilha, sem API", mostra "Planilha: Disponível" e conta como pendência, então o cliente não aparece como "Tudo pronto".
- **Leitura falhou:** cada conta mostra "Informação indisponível" e o resto do cadastro carrega normalmente. Nunca aparece "desconectada" por falta de dado.
- **Flag desligada:** a tela é a de antes, inclusive "Sem conexão por API", sem nenhum botão para a Central.
- **Ações:** os cartões só ganham links para a Central. "Gerenciar integração" (Shopee e ML) abre o painel da conta. A ação do cartão Shopee depende do estado: Conectar conta ou Completar autorizações (admin, abre o assistente), Acompanhar autorização, Revisar vínculo, Ver falha; para o gestor, Solicitar autorização. Nenhum link é gerado ao criar conta. As ações do ML (Conectar, Copiar link, Reconectar, Testar, Desconectar) não mudaram.
- **Ida e volta:** a Central recebe `integracao`, `cliente` e `origem=clientes`, mostra "Voltar para Clientes e Contas" e volta ao mesmo cliente. Em "Nova integração", o admin tem "Adicionar conta a este cliente" e "Cadastrar novo cliente": os dois abrem os formulários atuais de Clientes e Contas e, ao salvar a conta, voltam para a Central com o assistente da conta nova aberto.
- **IDs da URL:** só abrem o que está no recorte de quem entrou. Conta ou cliente de outra carteira é ignorado.

## Permissões

| | Admin | Gestor da carteira | Membro do Squad | Pessoa interna sem Squad | Seller e demais papéis |
|---|---|---|---|---|---|
| Ver contas | Todas | Só da carteira | Só da carteira | Lista vazia, com explicação | 403 |
| Diagnóstico e última tentativa | Sim | Não | Não | – | – |
| Gerar link Shopee, completar apps pendentes ou revogados, nova jornada após expirar | Sim | Sim, na carteira | 403 | 404 | 403 |
| Link de conexão do ML e mensagem pronta | Sim | Sim, na carteira | 403 | 404 | 403 |
| Substituir link ativo | Sim, com confirmação | Com confirmação e a mesma loja esperada | 403 | 404 | 403 |
| Conta com conflito de identidade | Resolve | Solicitar suporte (409) | Solicitar | – | – |
| Pedir autorização | – | Sim | Sim | – | – |
| Cancelar link, renovação forçada, confirmar loja, corrigir vínculo | Sim | 403 | 403 | 403 | 403 |
| Rotas gerais `/shopee/live/*` | Sim | 403 | 403 | 403 | 403 |

- **Gestor da carteira:** gestor do cliente (`cliente_responsaveis`, papel gestor) ou gestor/coordenador do Squad atual do cliente (`squad_members.funcao`). É a mesma régua da coluna "Responsável". Outros membros do Squad veem a carteira, mas só pedem. Nada novo no banco.
- **Membro do Squad:** qualquer pessoa interna com Squad ativo, a mesma regra do Painel de Contas.
- **Verificação:** o papel, a carteira e a função são lidos do banco a cada chamada; nada vindo do navegador é aceito como prova. Quem perde a função ou a carteira perde a permissão na hora. Conta fora da carteira e conta inexistente dão a mesma resposta.
- **Identidade:** o gestor passa pelo mesmo caminho e pelas mesmas travas da administração (PR #523). Conta sem loja exige Shop ID esperado, que não pode pertencer a outra conta. Conta vinculada usa a loja dela e recusa outra. Um link substituto mantém a loja esperada do link ativo (`LOJA_DA_JORNADA`). O gestor usa a validade padrão.
- **Registro:** cada geração ou recusa vai para `activity_logs` com pessoa, perfil, cliente, conta, marketplace, loja esperada, aplicativos, resultado (`sucesso`, `falha`, `negado`) e horário. O link e o token nunca são gravados: o token existe só como hash na jornada, como antes.
- **Chave de recuo:** `CENTRAL_INTEGRACOES_GESTOR_LINKS=false` devolve os gestores ao "Solicitar autorização" sem desligar a Central. Ausente = liberado, e só vale com a Central ligada.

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
- **Loja desligada na Shopee** (`shop_no_linked`): o refresh nunca mais passa. O aplicativo volta a ser pedido pelo link unificado. Vale só para esse código exato; erro de rede, falha temporária da Shopee e renovação pendente não pedem nova autorização, e aplicativo saudável nunca entra no link.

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
| Regras de saúde, pendências e estado do cadastro (`centralIntegracoesRegras.test.js`) | 25/25 |
| API com autenticação e PostgreSQL reais (`centralIntegracoes.postgres.cjs`), incluindo 10 casos de gestor | 35/35 |
| Jornada Shopee, unidade e PostgreSQL (inclui `shop_no_linked`) | Todos passam |
| Contas do cadastro, permissões e bases (7 arquivos já existentes) | Todos passam |
| `frontend-react` completo | 1.111/1.111 |
| Portal: Clientes e Contas, Shell, jornadas (28 arquivos) | 27 passam; ver abaixo |
| Navegador, Central: filtros, painel, pendências, falhas, autorização, perfis | 46/46 |
| Navegador, gestor gerando link nas duas telas | 12/12 |
| Navegador, Clientes e Contas: estados, cadastro, ida e volta, gestor, ML, falha, flag | 44/44 |
| Navegador, Clientes e Contas: 4 resoluções, sem rolagem lateral | 20/20 |
| Erros de console e chamadas externas | Nenhum; só o Google Fonts |

- `ui-ux-wave1-convergence.test.js` **já falhava na versão base**: não conhece três consultas do menu. A consulta nova (`/integracoes/config`) entrou na mesma lista.
- O total do `frontend-react` caiu em relação à v1 porque as regras, e os testes delas, foram para o servidor.
- Um teste antigo de `clientes-diagnostico-ui` exigia que só contas do Mercado Livre tivessem ações para quem não é admin. Isso mudou de propósito: a Shopee ganha atalhos para a Central, só links e sem chamada à API. O teste agora confere exatamente isso.
- A suíte completa do servidor não foi executada, só os arquivos ligados a esta mudança.
- Os roteiros de navegador são avulsos e não estão no repositório.

## Comparação com as telas administrativas

Feita com o banco real em transação somente leitura, sem servidor, worker nem chamada a marketplace.

- **Mercado Livre:** nenhuma diferença.
- **Shopee:** depois da correção de `shop_no_linked`, nenhuma diferença entre a Central e a regra da jornada unificada (a mesma de `shopee-admin.html`) em todos os aplicativos comparados. A conta que divergia agora pede o aplicativo pelo link unificado.
- **Clientes e Contas:** nenhuma conta aparece em situação melhor que na Central. Algumas aparecem pior, por pendência de cadastro (por exemplo, base de custos), que não é assunto da Central.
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

1. **Seller:** nenhuma página do seller entrega link de conexão. O link continua chegando ao seller por quem o gera, como já acontece no Mercado Livre.
2. **Gestor:** gera link só nas contas da carteira que ele responde. Não cancela link, não renova, não confirma loja e não resolve conflito.
3. **Renovação forçada:** só Shopee. O Mercado Livre não tem equivalente seguro por conta.
4. **Mercado Livre:** o link é fixo e público por conta; o servidor não registra quando foi enviado ou aberto.
5. **Aviso ao admin:** o pedido do gestor aparece na conta, mas o Portal não envia notificação.
6. **Histórico:** só o que foi registrado. Das renovações, apenas a última.
7. **Correção de vínculo entre contas:** continua sendo procedimento técnico, fora da tela.
8. **Celular:** o menu compartilhado do Portal ocupa boa parte da primeira tela. Não foi alterado.

## Ativação

1. Publicar servidor e Portal com a flag ausente. Nada muda para ninguém: Clientes e Contas pergunta `/integracoes/config`, recebe "desligada" e fica como antes.
2. Confirmar que o menu não mudou, que Clientes e Contas não mostra atalhos para a Central e que `GET /integracoes/contas` responde 404 com login.
3. Definir `CENTRAL_INTEGRACOES_ENABLED=true` e reiniciar a API. A flag vale para todos os perfis ao mesmo tempo.
4. Antes de divulgar: entrar como admin e como dois gestores de Squads diferentes, conferir as carteiras nas duas telas e medir o tempo da lista.
5. Conferir a identidade das contas "não verificadas" com os sellers. A Central mostra a lista; não decide.

Para tirar só a geração de link dos gestores: `CENTRAL_INTEGRACOES_GESTOR_LINKS=false` e reiniciar a API.

**Rollback:** remover a variável e reiniciar a API. O menu some, as rotas voltam a 404 e Clientes e Contas volta à tela anterior na próxima carga. Não há dado a desfazer. A correção de `shop_no_linked` não depende da flag: para desfazê-la, é preciso reverter o commit dela.

## Capturas

Em `docs/central-integracoes/screenshots/`, só com dados sintéticos, em `1366x768`, `1440x900`, `1920x1080` e `390x844`:

`01-principal`, `02-pendencias`, `03-drawer-saudavel`, `04-drawer-conflito`, `05-autorizacao`, `06-gestor`, `07-tema-escuro`, `08-autorizacao-envio`, `09-cliente-ativo`, `10-clientes-integracao`, `11-clientes-planilha-sem-api`
