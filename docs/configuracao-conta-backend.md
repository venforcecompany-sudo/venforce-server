# Configuração de conta no backend

As rotas autenticadas `/me/perfil` e `/me/senha` ficam protegidas pelo
`authMiddleware`. A troca de senha usa o hash já carregado em `req.user.password`
por esse middleware. A gravação é compare-and-set: o `UPDATE` só altera a senha
se o hash ainda for o mesmo, impedindo que duas trocas concorrentes sobrescrevam
uma à outra.

O limite de `/me/senha` permite cinco chamadas por usuário em uma janela de 15
minutos. **Todas as chamadas contam, inclusive chamadas válidas**, para limitar
o custo do bcrypt. O estado vive apenas na memória de cada processo; workers e
instâncias diferentes não compartilham contador. Entradas ainda dentro da
janela nunca são removidas para abrir capacidade a outra conta. Se as 10.000
entradas estiverem ocupadas por janelas vivas, novas contas recebem `503` até
haver capacidade. Ao esgotar as cinco chamadas de uma conta, a rota retorna
`429` com `Retry-After` em segundos.

Erros de troca de senha incluem `code` no JSON: `VALIDACAO_SENHA`,
`SENHA_ATUAL_INCORRETA`, `SENHA_REUTILIZADA`, `CONCORRENCIA_SENHA`,
`LIMITE_TENTATIVAS_SENHA` e `CAPACIDADE_LIMITADOR_SENHA`.
