# Central de Integrações: frontend

Página React publicada em `Portal/central-integracoes.html`. Regras, permissões, API e ativação estão em `CENTRAL_INTEGRACOES_IMPLEMENTACAO.md`.

```bash
cd frontend-react
npm run build:central-integracoes   # publica página e assets em Portal/
npx vitest run src/pages/CentralIntegracoesPage.test.jsx src/services/integracoes src/utils/integracoes
```

## Estrutura

| Camada | Onde | Papel |
|---|---|---|
| Página | `src/pages/CentralIntegracoesPage.jsx` | Filtros, ordem e o que está aberto |
| Componentes | `src/components/centralIntegracoes/`, `src/styles/central-integracoes.css` | Recebem dados e devolvem eventos |
| Carga | `src/hooks/useCentralIntegracoes.js` | Busca, atualização e estados de falha |
| API | `src/services/integracoes/index.js` | Única fonte de dados; sem dado de reserva |
| Textos e filtros | `src/utils/integracoes/` | Rótulos, datas, filtros e mensagem ao seller |

Nenhuma regra de saúde fica aqui: cada conta chega classificada do servidor.

## Decisões da tela

- **URL:** a conta aberta usa `integracao=`. `cliente` e `conta` pertencem ao menu do Portal e são preservados.
- **Cliente ativo:** com um cliente escolhido no Portal, aparece a opção "Só {cliente}". O padrão é a carteira inteira.
- **Pendências:** a contagem da aba soma só o que depende de alguém agora. "A conferir" e "Só acompanhar" começam recolhidos.
- **Falha ao atualizar:** os dados já carregados ficam, com o horário deles. Sem acesso ou com o recurso desligado, saem da tela.
- **Atualizar** relê a API interna. A página também relê ao voltar para a aba depois de 5 minutos.
- **Conflito de identidade:** o passo sugerido é revisar o vínculo, com a pergunta ao seller pronta; nunca gerar outro link.
- **TikTok Shop:** aparece como "Em breve", por estar fora do cadastro de contas.
