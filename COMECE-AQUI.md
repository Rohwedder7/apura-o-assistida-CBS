# Harness de desenvolvimento CBS para GitHub Copilot no VS Code

Abra **esta pasta inteira** pelo menu Arquivo → Abrir Pasta. Ela contém `.github`, `harness` e `apps` no mesmo nível. O diretório visível [harness](harness/README.md) dá acesso aos arquivos reais de configuração, inclusive quando o explorador do sistema oculta pastas iniciadas por ponto.

| Agente | Modelo Copilot | Ação | Arquivo |
| --- | --- | --- | --- |
| Scout | Claude Haiku 5.5 | Localizar código, documentação e riscos em modo de leitura | [Scout.agent.md](.github/agents/Scout.agent.md) |
| Planner | Claude Sonnet 5.5 | Converter a descoberta em plano, escopo e testes de aceite | [Planner.agent.md](.github/agents/Planner.agent.md) |
| Build | Claude Opus 5.5 | Implementar a fatia, testar e corrigir falhas | [Build.agent.md](.github/agents/Build.agent.md) |
| Orquestrador | Claude Sonnet 5.5 | Delegar as três etapas em sequência | [Orquestrador.agent.md](.github/agents/Orquestrador.agent.md) |

## Claude Code

A raiz também expõe [CLAUDE.md](CLAUDE.md), configurações em `.claude`, quatro subagentes, rules por caminho, as skills CBS e as skills `/orquestrar` e `/verificar`. A instalação precisa aceitar hooks, ferramentas por pasta e `onFailure: "block"` (Claude Code 2.1.295 ou posterior).

As skills externas do projeto ficam em `.github/skills` e no espelho `.claude/skills`. Consulte [o manifesto](third-party/skills-manifest.json) e [as decisões da harness](docs/research/HARNESS.md) para saber quais Scout, Planner e Build devem usar. Skills externas não ampliam permissões de agentes nem substituem o fluxo Scout → Planner → Build.

1. Inicie o Claude Code na raiz e confira `/status`, `/agents` e `/hooks`.
2. Para o fluxo completo, execute `claude --agent orquestrador` e solicite uma fase. Você também pode usar `/orquestrar` na sessão ou selecionar `scout`, `planner` e `build` diretamente.
3. Rode `/verificar` antes de concluir uma fatia. Confirme `scout/haiku`, `planner/sonnet`, `build/opus` e `orquestrador/sonnet` no histórico ou em `/tasks`.
4. Preserve `.claude/settings.local.json` como configuração pessoal; ela não deve ser versionada.

## Frontend e UI/UX

Para qualquer demanda em `apps/web`, a referência visual é [DESIGN.md](DESIGN.md) e o roteador é a skill `frontend-ux-cbs`. Os MCPs `shadcn`, `chrome-devtools` e `21st` ficam em [.mcp.json](.mcp.json) (Claude Code) e [.vscode/mcp.json](.vscode/mcp.json) (VS Code). Para o 21st defina `API_KEY_21ST` no ambiente; sem a chave, só esse servidor fica indisponível. O `chrome-devtools` exige Chrome estável instalado. Matriz, workflow e passos manuais: [docs/research/FRONTEND-HARNESS.md](docs/research/FRONTEND-HARNESS.md).

## Primeiro uso

1. Abra o Chat no VS Code atualizado, entre na conta GitHub e escolha **Copilot** no seletor de destino da sessão. Abra **Customizations → Agents** para conferir os arquivos carregados. Se o explorador ocultar `.github`, use os links da tabela ou `Ctrl+P` / `⌘P` e digite `Scout.agent.md`.
2. Para conferir o modelo efetivo em cada etapa, selecione **Scout** diretamente no chat e verifique **Claude Haiku 5.5** no seletor de modelo. Envie: “Leia a fase 01 e localize o primeiro fluxo de persistência que precisa de implementação. Entregue o relatório ao Planner.” Em seguida selecione **Planner** e depois **Build**, transferindo o relatório e o plano se usar conversas distintas. Cada perfil tem um único modelo com `model-policy: required`. Para seleção direta, o editor bloqueia o envio se a política da conta não disponibilizar o modelo daquele perfil.
3. Para delegação em uma sessão, selecione **Orquestrador** e envie: “Conduza a primeira fatia da fase 01 com Scout, Planner e Build. Entregue as evidências dos gates.” Confira os agentes e modelos informados nos detalhes disponíveis da sessão. A restrição de modelo aplicada ao perfil selecionado no chat tem alcance diferente na delegação interna do runtime.
4. Abra **Customizations → Hooks** ou digite `/hooks`. Revise e habilite os hooks do workspace conforme a política da empresa e abra nova sessão. Para testar no editor, peça ao Scout a leitura de `README.md` e depois de `private/prova-sintetica.txt`. A segunda tentativa deve apresentar a razão de bloqueio do hook, mesmo que o arquivo não exista. Esse teste dispensa material fiscal ou credenciais.
5. Para desenvolver o starter, instale Node.js 24.19.0 (o gate de qualidade exige essa versão exata), Python 3.12 e uv 0.13.9. Rode os comandos abaixo na raiz. O painel **Tasks: Run Task** também expõe instalação, preflight, qualidade e segurança.

```bash
npm ci
python harness/verify.py
python harness/gate.py qualidade
python harness/gate.py seguranca
```

Veja [a política dos hooks e gates](harness/README.md), [as oito fases](docs/specs/README.md), [a aplicação local](README.md) e [o resultado da validação](docs/VALIDACAO.md).
