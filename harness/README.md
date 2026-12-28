# Arquivos da harness

| Recurso | Implementação |
| --- | --- |
| Perfis do Copilot | [Scout](../.github/agents/Scout.agent.md), [Planner](../.github/agents/Planner.agent.md), [Build](../.github/agents/Build.agent.md), [Orquestrador](../.github/agents/Orquestrador.agent.md) |
| Regras do projeto | [Instruções Copilot](../.github/copilot-instructions.md), [regras gerais](../AGENTS.md), [regras por caminho](../.github/instructions) |
| Skills compartilhadas | [Memória e coordenação](../.github/skills/megabrain-cbs/SKILL.md), [implementação](../.github/skills/superpoder-entrega/SKILL.md), [UI/UX](../.github/skills/figma-ui/SKILL.md), [Receita](../.github/skills/receita-cbs/SKILL.md), [conciliação](../.github/skills/conciliacao-cbs/SKILL.md), [Prisma](../.github/skills/prisma-postgres/SKILL.md), [revisão](../.github/skills/revisao-segura/SKILL.md) |
| Hooks | [Registro JSON do Copilot](../.github/hooks/cbs.json), [implementação Node](hook.mjs), [política compartilhada](policy.mjs), [testes da política](test_policy.mjs), [testes Copilot](test_hooks.mjs), [testes Claude](test_claude_hooks.mjs) |
| Gates | [Executor](gate.py), [preflight](verify.py) e [testes do preflight](test_verify.py), [links locais](check_docs.py) e [testes](test_check_docs.py), [registro de aceite](check_acceptance.py) e [testes](test_check_acceptance.py), [estado atual](check_state.py) com [identificador de conteúdo](tree_id.py) e [testes](test_check_state.py), fronteiras da [API](check_boundaries.py) e da [web e persistência](check_boundaries.mjs) com testes em [Python](test_check_boundaries.py) e [Node](test_check_boundaries.mjs), [cobertura da API, da persistência e da web](check_coverage.py) com [configuração do coverage](coverage.rc), [baseline](coverage-baseline.json) e [testes](test_check_coverage.py), [varredura de segredos](scan_secrets.py), [testes de segurança](test_security.py), [contrato dos gates](test_gate.py), [modelo de ameaças](../THREAT-MODEL.md) com [verificador](check_threat_model.py) e [testes](test_check_threat_model.py) |
| Backup e restauração | [Script](backup_restauracao.py) e [testes](test_backup_restauracao.py), [guia](../docs/BACKUP-RESTAURACAO.md) |
| Especificações | [Índice docs/specs](../docs/specs/README.md), [ordem de implementação](../docs/specs/SPEC.md), [registro dos 21 ATs](../docs/specs/referencias/aceite-registro.json) |
| Integração | [GitHub Actions](../.github/workflows/ci.yml), [tarefas VS Code](../.vscode/tasks.json), [MCP Context7 no VS Code](../.vscode/mcp.json), [MCP Figma no Claude Code](../.mcp.json) |
| Claude Code | [Memória](../CLAUDE.md), [settings](../.claude/settings.json), [subagentes](../.claude/agents), [rules](../.claude/rules), [skills](../.claude/skills) |
| Design e frontend | [DESIGN.md](../DESIGN.md), [validador](check_design.py) e [testes](test_check_design.py), [workflow de UI/UX](../docs/research/FRONTEND-HARNESS.md), [skill roteadora](../.github/skills/frontend-ux-cbs/SKILL.md), MCPs em [.mcp.json](../.mcp.json) e [.vscode/mcp.json](../.vscode/mcp.json) |
| Skills externas | [Manifesto de proveniência](../third-party/skills-manifest.json), [validador](check_skills.py), [testes](test_check_skills.py) |

## O que cada controle faz

- **sessionStart** inclui orientações sobre o fluxo e o arquivo AGENTS.md ao iniciar a sessão, e o ID da tarefa em execução ou os IDs bloqueados e pendentes do [bloco de estado](#estado-atual-e-dependências).
- **preToolUse** nega chamadas com caminhos reconhecidos de `.env` e variantes (exceto `.env.example`), certificados/chaves, pastas `private/` e `secrets/` e parâmetros documentados de URLs de storage assinadas. O hook trata argumentos em objeto ou JSON serializado, caminhos diretos (inclusive `notebook_path`, `glob` e o `pattern` da ferramenta Glob; no Grep, `pattern` é texto), texto de comandos e cabeçalhos de patch reconhecidos. No macOS, só o prefixo absoluto dos temporários do sistema (`/private/` seguido de `tmp/` ou `var/`) é ignorado, sem `..` no caminho; o restante continua examinado. No Copilot, também nega `git push` e `gh pr create` como comando; no Claude, isso fica na lista `deny`. Nos campos de texto livre `query`, `q`, `prompt`, `content`, `text`, `message`, `question` e `topic`, e em `url`/`uri`, também nega CNPJ com máscara, CNPJ de 14 dígitos com dígitos verificadores válidos e sequência isolada de 44 dígitos (formato de chave NF-e). Texto livre não é tratado como caminho: mencionar um arquivo reservado em um prompt é permitido, mas URL assinada é negada. Escritas locais (`edit`, `create`, `create_file`, `write`, `apply_patch`, `replace_string_in_file`, `multiedit`, `notebookedit`) não são inspecionadas por identificador fiscal, porque o destino é o workspace e fixtures sintéticas precisam desses formatos; o caminho de destino continua inspecionado. Caminhos e comandos de shell não são inspecionados por identificador fiscal para não bloquear timestamps de 14 dígitos. As demais chamadas seguem o fluxo de permissões do host. O script não grava argumentos nem payloads.
- **postToolUse** lembra o agente de executar os gates depois dos tipos de edição reconhecidos e informa a tarefa em execução, ou avisa que não há. A execução obrigatória dos comandos no CI ocorre no workflow.
- **Claude `PreToolUse`** usa a mesma política de caminhos, entradas, URLs reservadas e identificadores fiscais em texto do Copilot. A configuração Claude bloqueia se o adaptador falhar ou atingir o timeout. A execução obrigatória dos comandos no CI ocorre no workflow.
- **preflight** (`verify.py`) confere perfis, hooks, rules, as oito fases 00–07 em `docs/specs/SPEC-NN[letra]-*.md` com `## Critérios de aceite`, o índice `docs/specs/README.md`, a integridade das skills externas, o espelho byte a byte de todas as skills do manifesto (locais e externas) em `.claude/skills`, os links locais e o registro de aceite. Também exige que a linha `Entrega obrigatória` de Scout, Planner e Build, nos dois clientes, seja igual à tabela de [AGENTS.md](../AGENTS.md); não prova que o agente a cumpriu. Reprova se faltar algum dos 17 itens mínimos de `permissions.deny` em `.claude/settings.json`; itens extras são aceitos. Por fim, valida o [bloco de estado e a ordem das SPECs](#estado-atual-e-dependências).
- **roteador de skills de UI** (`skill-router.mjs`, evento Claude `UserPromptSubmit` e `PreToolUse` em `Edit`/`Write` sob `apps/web`) injeta automaticamente o conteúdo da skill `frontend-ux-cbs` no contexto, uma vez por sessão e por agente, e manda invocar a skill do gatilho (movimento, shadcn, acessibilidade, UX). Hook não executa skill por si: injeta o roteador e a ordem de invocação. Ignora textos que começam como aviso interno (notificação de tarefa ou mensagem de agente); é heurística, sem campo documentado no evento. Falha não bloqueia (`onFailure: continue`). Só no Claude Code; o Copilot não tem esse evento documentado e segue por instrução. Exige o mesmo Claude Code 2.1.295 ou posterior dos demais hooks (a 2.1.81 ignora `args`).
- **design** (`check_design.py`) exige as 10 seções do DESIGN.md, tokens iguais aos de `index.css` nos dois sentidos (toda cor do CSS documentada; todo token documentado existente e com o mesmo valor), MCPs `shadcn`, `chrome-devtools` e `21st` presentes nos dois arquivos de configuração com pacote `npx` em versão exata (sem `@latest`), cabeçalhos só por variável ou input, `chrome-devtools` com `--isolated` e `--no-usage-statistics`, agentes ligados à skill `frontend-ux-cbs` e Build sem `evaluate_script`, `upload_file` ou `set_logpoints`. Não substitui revisão visual nem inspeção no navegador.
- **links locais** (`check_docs.py`) resolve links Markdown relativos e caminhos do repositório citados em Markdown da raiz, `docs/`, `harness/`, `contracts/`, perfis e instruções Copilot/Claude, skills locais, wrapper Figma e skills exclusivas do Claude. URLs externas não são consultadas e o conteúdo upstream das skills vendorizadas fica fora, pois é fixado por hash.
- **registro de aceite** (`check_acceptance.py`) exige os 21 ATs da [matriz](../docs/specs/referencias/aceite-e-operacao.md) no [registro](../docs/specs/referencias/aceite-registro.json), com título e RF iguais. Um AT `implementado` ou `validado` precisa apontar para arquivo de teste existente que cite o ID. Com todos `pendente`, o resultado é informativo e não indica cobertura de aceite.
- **qualidade** executa o preflight e os testes da harness (preflight, links, aceite, skills, contrato dos gates, política e hooks), aplica Ruff, valida schema e geração Prisma, confere [fronteiras e ciclos de importação](#fronteiras-e-ciclos-de-importação), compila o serviço TypeScript, roda os testes FastAPI (`apps/api/tests`), da persistência sem banco e da web com [cobertura](#cobertura-da-api-da-persistência-e-da-web) e faz typecheck e build web. Não há testes end-to-end de navegador nem testes contra PostgreSQL real nesse gate.
- **seguranca** testa o scanner, detecta nomes de arquivos reservados e alguns formatos conhecidos de segredos em código, confere o modelo de ameaças, aplica regras de segurança Ruff ao backend, executa os testes de API dos controles obrigatórios e audita dependências com uv e npm. O npm reprova achados altos/críticos. Em repositório Git, o scanner considera os arquivos rastreados e os arquivos novos visíveis ao Git. Em uma pasta extraída, percorre os arquivos locais exceto saídas de build e dependências. Nesse modo, um `.env` local é apontado pelo nome.
- **modelo de ameaças** (`check_threat_model.py`) confere o [THREAT-MODEL.md](../THREAT-MODEL.md): oito seções, IDs, estados, se cada SPEC, ADR e decisão citada existe e se cada evidência aponta para um teste existente e ativo. Com `--run-tests`, executa os testes de API fixados em `REQUIRED_CONTROLS` e exige ao menos um caso aprovado e nenhum pulado por teste. Detalhes [abaixo](#modelo-de-ameaças-no-gate-de-segurança).
- **docker** e **docker dados gravados** rodam no GitHub Actions após os dois gates, cada um na sua pilha Compose; **banco** roda o `test:db` em PostgreSQL 17, em paralelo aos gates. **docker** aplica a migration e exercita a página e endpoints via Compose. O workflow tem permissão de leitura de conteúdo. Para impedir merge quando algum gate falhar, configure um ruleset na branch e exija os checks **CBS / qualidade**, **CBS / seguranca**, **CBS / docker**, **CBS / banco** e **CBS / docker dados gravados**.

A proteção pré-ferramenta faz correspondência sobre argumentos conhecidos. Ferramentas externas, comandos indiretos, conteúdo fiscal arbitrário e permissões do sistema precisam dos controles do host e do repositório. Alias e `sh -c` escapam da detecção de push e PR. No Copilot, um hook `preToolUse` de comando que sai com código diferente de zero nega a chamada; só o timeout a libera para o fluxo normal de permissão ([documentação](https://docs.github.com/en/copilot/reference/hooks-configuration)). No Claude Code, o `PreToolUse` declara `onFailure: "block"`. Na versão 2.1.81 do Claude Code, os hooks declarados com `args` não protegem: resta a lista `deny`. A detecção fiscal é por padrão textual: CNPJ alfanumérico, identificadores fragmentados e conteúdo fiscal sem esses formatos não são reconhecidos. Os gates retornam código diferente de zero quando falham. A auditoria de dependências precisa de rede.

## Modelo de ameaças no gate de segurança

Etapas de `seguranca`, na ordem: `test_security.py`, `scan_secrets.py`, `test_check_threat_model.py`, `check_threat_model.py`, Ruff S, `check_threat_model.py --run-tests`, `uv audit` e `npm audit`. O gate para na primeira falha e devolve o código dela.

| Código do verificador | Significado | O que fazer |
| --- | --- | --- |
| 0 | Aprovado | Nada |
| 1 | `Falha de política`: documento, referência ou teste reprovado | Corrigir o que a mensagem aponta (ID e linha) |
| 2 | `Bloqueio técnico`: `uv` ausente, arquivo ilegível ou pytest interrompido | Corrigir o ambiente e rodar de novo; não houve verificação |

**Onde cada prova roda.** Os testes de API obrigatórios rodam em `seguranca` (e de novo em `qualidade`, com a suíte toda). Os da persistência sem banco e os da web rodam só em `qualidade`. Fora dos gates ficam o `test:db` (histórico append-only e lease de jobs), que a CI roda no job `banco`, e o `smoke_cofre.py` (política no cofre real), manual: sem execução registrada, não estão comprovados na entrega.

**Manutenção.**

- Controle novo: escreva o teste e inclua a linha na tabela de `Global invariants`, com a coluna Gate igual ao lugar onde o teste roda.
- Coluna SPEC/ADR: `sem SPEC localizada` ou itens separados por `;`, como `SPEC 06A` e `ADR 020 D2 e D3`. Cada item precisa de um único arquivo em `docs/specs` ou `docs/decisions`, e cada decisão, do item `- **Dn ·` no ADR.
- Para torná-lo obrigatório, inclua o ID em `REQUIRED_CONTROLS` e no piso de `test_check_threat_model.py`.
- Renomear ou mover um teste obrigatório reprova o gate até o documento e a constante mudarem no mesmo diff.
- `test_gate.py` fica em `qualidade` e confere as etapas de `seguranca`; `test_check_threat_model.py` faz o inverso. Mudar etapas exige atualizar esses testes.

**Limites.** Quem altera documento, constante e piso juntos ainda rebaixa um controle; a barreira é a revisão do diff. Nos testes Node a conferência de teste ativo é textual. O gate prova que o teste passou, não que a asserção basta.

**Recuperação.** Reverta só os arquivos do modelo e as etapas correspondentes em `gate.py`. Não há dado, volume ou migration envolvido.

## Estado atual e dependências

`check_state.py` lê o bloco entre os marcadores `estado-atual:inicio` e `estado-atual:fim`, no topo do [STATE.md](../docs/memory/STATE.md). É um JSON com `formato` 1 e a lista `tarefas`. Todos os campos são obrigatórios, mesmo quando `null` ou vazios.

| Campo | Conteúdo |
| --- | --- |
| `id`, `spec` | ID como `H1.2A` ou `C01`; SPEC existente, como `06A`, ou `null` |
| `estado` | `pendente`, `em_execucao`, `bloqueada` ou `concluida` |
| `depende_de` | IDs do próprio bloco |
| `escopo`, `autorizacao` | Texto. `escopo` diz o objetivo, o que pode e o que não pode mudar; `autorizacao` só pode ser `null` em `pendente` e `bloqueada` |
| `evidencia` | `null` ou `data`, `secao` (título exato de uma seção `##` do histórico) e `identificador` do conteúdo, obrigatório em `concluida` |
| `bloqueio` | `tipo` (`externo` ou `interno`) e `motivo` se `bloqueada`; senão, `null` |
| `proxima_acao` | Texto; `null` só em `concluida` |
| `pre_requisitos` | Objeto de SPEC para título de seção; vazio se não houver |
| `referencia` | `null` ou `branch`, `head` e `arquivos` (caminhos relativos, sem o STATE.md); obrigatória e com ao menos um arquivo em `concluida`. `head` é o commit de partida da fatia, anterior ao commit que a grava |

- No máximo uma tarefa em execução. Iniciar ou concluir exige autorização e dependências concluídas; concluir exige evidência e referência.
- **Registro de encerramento.** A seção citada por cada tarefa `concluida` precisa das linhas `- Resultados...:`, `- Limites:` e `- Próxima ação:` e da expressão `Próximo teste:`, todas com texto na mesma linha. No máximo 20 linhas não vazias e 4.000 caracteres, sem contar o título, e nenhuma cerca de código. Não há dispensa; seção que o bloco não cita não é examinada.
- Tarefa em execução com SPEC exige, em `pre_requisitos`, cada dependência direta da tabela do [SPEC.md](../docs/specs/SPEC.md), sem tarefa aberta para ela.
- Na tabela, reprovam linha repetida, dependência sem arquivo, ciclo e SPEC fora dela.

**Correção.** A mensagem `Estado: ...` traz o ID e o campo, sem repetir o texto. Em `registro de encerramento incompleto ou longo demais`, complete ou resuma a seção citada; a saída completa dos comandos não entra. Para encerrar, siga a [ordem de encerramento](#mudança-sem-tarefa).

**Orientação e gate.** Nos dois clientes, `state.mjs` lê o bloco no início da sessão e após cada escrita e devolve só IDs e frases fixas, sem escopo nem motivo. É orientação: não nega ferramenta nem impede encerrar. Bloco inválido gera aviso no hook; quem reprova é o preflight, em `qualidade`. Falha em `state.mjs` não afeta o `PreToolUse`.

**Limites.** Bloco desatualizado orienta errado. Os hooks só avisam sobre mudança sem tarefa; quem reprova é o [preflight](#mudança-sem-tarefa). No Claude Code 2.1.81 os hooks não rodam como declarados e não há essa orientação. O verificador confere forma e coerência. Não confere se o `escopo` diz o que pode e o que não pode mudar nem se o diff o respeita: isso é revisão humana. Não prova que o usuário autorizou, que a evidência ou o registro é verdadeiro nem que `referencia` corresponde ao Git.

## Mudança sem tarefa

Sem tarefa em execução, o preflight calcula o identificador do conteúdo (`tree_id.py`) e exige que ele seja igual ao da evidência de alguma tarefa concluída. Vale para toda mudança, de agente ou feita à mão. O identificador é um SHA-256 de caminho, tipo, bit executável e conteúdo dos arquivos que o Git vê, inclusive os novos não ignorados, sem o STATE.md. Commitar o mesmo conteúdo não muda o valor.

| Situação | Resultado |
| --- | --- |
| Tarefa em execução ou pasta sem Git | Não confere, avisa e segue |
| Conteúdo igual ao de uma evidência | Aprovado |
| Conteúdo diferente, nenhum identificador registrado ou caminho reservado visível ao Git | `Estado: ...`, código 1 |
| Git ausente, arquivo ilegível ou submódulo | `Bloqueio técnico: ...`, código 2 |

**Ordem de encerramento.**

1. Com a tarefa em execução, termine os arquivos e rode os gates.
2. Escreva a seção no STATE.md, com os itens do [registro de encerramento](#estado-atual-e-dependências).
3. Rode `python3 harness/check_state.py --identificador`. Ele só imprime o valor e os arquivos novos que contam; confira essa lista.
4. Grave o valor em `evidencia`, mude `estado` para `concluida` e repita os gates. Se editar outro arquivo depois disso, recalcule.

**Edição à mão.** Com sua decisão, registre uma tarefa curta: `id` `M1` (depois `M2`...), `spec` `null`, `estado` `em_execucao`, `escopo` curto, com o objetivo, o que pode e o que não pode mudar, e `autorizacao` com a data. Encerre na ordem acima. Para desistir, desfaça a mudança.

**Merge e PR.** Se a `main` tiver mudanças que a branch não tem, o conteúdo do merge é novo e reprova, inclusive no PR. Traga a `main` para a branch e registre uma tarefa de integração.

**Arquivo pessoal.** Arquivo novo não ignorado conta. Guarde-o fora do repositório ou em `.git/info/exclude`.

**O que não prova.** Que a mudança pertence à tarefa em execução, que a evidência é verdadeira ou que o usuário autorizou. Quem edita o STATE.md pode gravar outro identificador; a barreira é a revisão do diff. Arquivo ignorado não é visto. As tarefas de `SEM_IDENTIFICADOR` são anteriores à regra; a lista é fechada. O bit executável no Windows vem do índice e não foi testado lá.

## Fronteiras e ciclos de importação

`check_boundaries.py` analisa `apps/api/cbs` com `ast`; `check_boundaries.mjs` analisa `apps/web/src` e `apps/persistence/src` com o TypeScript instalado e o `tsconfig.json` de cada um. Rodam em `qualidade`, depois de `check:persistence`.

| Onde | Regra | Fonte |
| --- | --- | --- |
| API | Sem driver de banco ou ORM | ADR 001 e ADR 009 |
| API | `cbs.rfb` e `cbs.rfb_download` só em `worker`, `rfb_simulator` e `rfb`; `rfb_credenciais` usa só `OAUTH_ERRORS` | SPEC 06D |
| Web | Sem Prisma, `pg` ou import de fora de `src` | AGENTS.md |
| Web | `fetch` só com texto ou template que comece em `/api`; sem XMLHttpRequest, WebSocket, EventSource ou sendBeacon | AGENTS.md e SPEC 06D |
| Persistência | Sem cliente HTTP, `fetch` ou import de fora de `src` | SPEC 06D e ADR 016 |
| Todas | Sem ciclo novo, import interno sem destino, import dinâmico sem alvo literal, extensão não analisada, app sem regra ou stack vazia | Esta seção |

Contam para ciclo os imports tardios, de tipo, dinâmicos literais e as reexportações. A dívida atual está em `DEBT`, por aresta: 6 na API e 4 na persistência.

| Código | Mensagem | O que fazer |
| --- | --- | --- |
| 1 | `Fronteira: ...` | Mover a chamada para o serviço dono |
| 1 | `Ciclo novo: a -> b` | Extrair o que é comum; não acrescentar em `DEBT` |
| 1 | `Dívida resolvida: retire a -> b` | Retirar a aresta de `DEBT` |
| 2 | `Bloqueio técnico: ...` | Rodar `npm ci` ou corrigir o arquivo; não houve verificação |

**Limites.** Só imports diretos são vistos: `import cbs` seguido de `cbs.rfb`, `createRequire` e `import.meta.glob` escapam. HTTP novo na API não é barrado. Na web, `fetch` chamado por alias escapa.

## Cobertura da API, da persistência e da web

`check_coverage.py` roda, em `qualidade`, os testes da API, os da persistência sem banco e os da web, uma vez cada. A API é medida pelo `coverage` do Python; as outras, pela coleta nativa do Node. Compara os itens **descobertos** de cada arquivo com [coverage-baseline.json](coverage-baseline.json) e apaga os relatórios.

| Código | Situação | O que fazer |
| --- | --- | --- |
| do teste | Build ou teste reprovado, ou pytest sem nenhum teste (5); nada é comparado | Corrigir o teste ou o código |
| 1 | `Piorou`, API: mais linhas ou mais branches descobertos, mesmo que a outra medida caia | Testar o que ficou descoberto |
| 1 | `Piorou`, web e persistência: mais linhas descobertas; ou mais branches ou funções sem que as linhas caiam | Testar o que ficou descoberto |
| 1 | `Piorou`: arquivo que deixou de ser carregado, ou arquivo `.py`, `.ts` ou `.tsx` novo, inclusive só de tipos, que nenhum teste carrega ou com item descoberto | Escrever o teste |
| 1 | `Melhorou`: dívida menor, arquivo carregado pela primeira vez ou retirado | Rodar `python3 harness/check_coverage.py --atualizar` e incluir a baseline no diff |
| 1 | O conteúdo do repositório mudou durante a execução | Rodar de novo sem editar |
| 2 | `Bloqueio técnico`: relatório, baseline, versões, Git, `uv` ou `scripts.test` fora do esperado | Corrigir o ambiente; não houve verificação |

Arquivo novo sem nada descoberto passa sem registro e continua protegido; a próxima atualização o inclui.

**Quem aumenta a dívida.** `--atualizar` só reduz. `--atualizar --aceitar-piora` aceita aumento e **só é usado com decisão do usuário**, inclusive para tela `.tsx` nova, código novo de banco na persistência e arquivo renomeado com dívida. A execução normal e o gate nunca escrevem.

**API.** [coverage.rc](coverage.rc) mede `apps/api/cbs` com branches e sem exclusão: `pragma: no cover`, `pragma: no branch`, `TYPE_CHECKING` e corpos `...` contam como o resto do código, e linha excluída no relatório bloqueia. Funções não são medidas. O verificador ignora variáveis `COVERAGE_*`, `CBS_*`, `PYTEST_ADDOPTS` e `PYTEST_PLUGINS` da sessão. Arquivo sem nenhuma linha executada, ou em subpasta sem `__init__.py` e fora do relatório, conta como nunca carregado.

**Formato de `scripts.test`.** Web: `node --test test/*.test.ts`. Persistência: `npm run build && node --test` e arquivos `test/<nome>.test.mjs`. Outro formato, `pretest` ou `posttest` bloqueiam até o verificador ser adaptado. Comentário `node:coverage` no código também bloqueia, porque esconderia linhas da contagem.

**Atualizar o Node, o Python ou o coverage.** A contagem só vale nas versões da baseline: Node e `coverage` exatos e a linha do Python, 3.12, sem fixar o patch. Com decisão do usuário: instale a versão nova, rode os testes, use `--atualizar --aceitar-piora` e confira as diferenças. No mesmo diff, mude `node-version` em `ci.yml`, que `test_gate.py` exige igual à da baseline, ou o `pyproject.toml` e o `uv.lock` da API. Os Dockerfiles não entram nessa conta.

**Limites.**

- Linha executada não prova que a regra está certa. Mede-se linha executada, não o número nem a qualidade dos testes: apagar um teste redundante, cujo código outros testes executam, passa. Vale para as três stacks.
- `test:db` fica fora: o código de banco aparece como descoberto. Na API, código executado em outro processo, como um `import cbs.main` em subprocesso, não é medido.
- Teste que dependa de relógio ou de sorteio pode mudar a contagem entre execuções.
- Arquivo nunca carregado pode crescer sem reprovar; o total de linhas deles sai em toda execução.
- O Node conta linhas em branco e comentários; o `coverage`, só instruções. A persistência é medida no JavaScript compilado, então os números não são linhas do `.ts`. `*.d.ts` e `src/generated` ficam fora.
- A comparação é por contagem: uma perda compensada por ganho igual no mesmo arquivo passa. Na web e na persistência, quando as linhas descobertas caem, também pode passar uma perda de branch ou função.
- Na CI em Linux, as contagens foram iguais às da baseline (execução 52317279310, e011b59, 2026-12-28).
- Um agente consegue rodar `--aceitar-piora`; o controle é a revisão do diff da baseline.

## Quadro dos controles de H1

O que cada controle impõe e o que ficou provado. **Instrução** depende de o agente cumprir; **hook** age na sessão; **teste** e **gate** reprovam quando alguém os roda; **humano** depende de uma pessoa. Sem indicação de cliente, vale para Claude e Copilot. Resultado de teste é da execução local na data indicada, no macOS, salvo onde a CI é citada. Os dois gates completos foram aprovados em H1.5 (2026-12-26).

| Controle | Arquivo | Como é imposto | Teste | Resultado | Lacuna |
| --- | --- | --- | --- | --- | --- |
| Contrato dos agentes | [AGENTS.md](../AGENTS.md), perfis dos dois clientes, [verify.py](verify.py) | Instrução; gate confere o texto dos seis perfis | [test_verify.py](test_verify.py) | 18 testes e preflight aprovados (2026-12-26) | Não prova que o agente cumpriu o contrato |
| Lista `deny` | [settings.json](../.claude/settings.json), [verify.py](verify.py) | Claude: permissão do cliente; gate exige os 17 itens. Copilot: não tem a lista; restam o hook e as ferramentas de cada perfil | [test_verify.py](test_verify.py) | Presença dos itens conferida (2026-12-26); recusa pelo cliente não executada | Só cobre os padrões escritos |
| Política nos hooks | [policy.mjs](policy.mjs), [claude-hook.mjs](claude-hook.mjs), [hook.mjs](hook.mjs) | Hook nos dois clientes; push e PR só no hook do Copilot. Falha do hook: Claude bloqueia; Copilot nega, mas libera no timeout | [test_policy.mjs](test_policy.mjs), [test_claude_hooks.mjs](test_claude_hooks.mjs), [test_hooks.mjs](test_hooks.mjs) | 121 testes aprovados, com os hooks como processo (2026-12-26) | Hook do Copilot nunca exercitado em sessão real. O `claude` do terminal é 2.1.81 (conferido em 2026-12-26) e não executa os hooks como declarados. No Copilot, push escapa por alias, `sh -c` e `git --no-pager push` |
| Roteador de UI | [skill-router.mjs](skill-router.mjs), [skill](../.github/skills/frontend-ux-cbs/SKILL.md) | Claude: hook que orienta e não bloqueia. Copilot: instrução | [test_claude_hooks.mjs](test_claude_hooks.mjs) | Aprovado, dentro dos 121 (2026-12-26) | Heurística; não prova que a skill foi usada. Não roda na 2.1.81 |
| Bloco de estado | [STATE.md](../docs/memory/STATE.md), [check_state.py](check_state.py), [state.mjs](state.mjs) | Gate; hook só orienta | [test_check_state.py](test_check_state.py) e os testes dos dois hooks | 43 testes do estado aprovados (2026-12-26) | Confere forma, não verdade |
| Registro de encerramento | [check_state.py](check_state.py) | Instrução para escrever; gate confere itens e tamanho | [test_check_state.py](test_check_state.py) | Aprovado, dentro dos 43 (2026-12-26) | Confere presença, não verdade; comentário HTML não é contado |
| Identificador de conteúdo | [tree_id.py](tree_id.py), [check_state.py](check_state.py) | Gate, sem tarefa em execução | [test_check_state.py](test_check_state.py) | Aprovado, dentro dos 43 (2026-12-26) | Quem edita o STATE.md pode gravar outro valor. Não testado no Windows |
| Fronteiras e ciclos | [check_boundaries.py](check_boundaries.py), [check_boundaries.mjs](check_boundaries.mjs) | Gate | [test_check_boundaries.py](test_check_boundaries.py), [test_check_boundaries.mjs](test_check_boundaries.mjs) | 13 e 64 testes aprovados; código atual sem violação nova (2026-12-26) | Só import direto. Dívida de 10 arestas. O [ADR 009](../docs/decisions/009-leitura-sap-rascunho.md), citado como fonte, ainda está "proposta" |
| Cobertura | [check_coverage.py](check_coverage.py), [baseline](coverage-baseline.json) | Gate; aumento da dívida é decisão humana | [test_check_coverage.py](test_check_coverage.py) | 38 testes do verificador aprovados (2026-12-26); medição das três suítes aprovada, igual à baseline (2026-12-26) | Contagem no Linux igual à baseline na CI (2026-12-28). Apagar teste redundante passa. `--aceitar-piora` pode ser executado por agente |
| Modelo de ameaças | [THREAT-MODEL.md](../THREAT-MODEL.md), [check_threat_model.py](check_threat_model.py) | Gate | [test_check_threat_model.py](test_check_threat_model.py) | 46 testes e documento aprovados (2026-12-26); 114 testes de API dos controles aprovados (2026-12-26) | `test:db` e `smoke_cofre.py` não executados em H1: G23, G24 e a parte real de G21 sem prova em H1. G26, G27 e G28 sem proteção. Desde C06 a CI roda o `test:db`; o `smoke_cofre.py` segue manual |
| CI | [ci.yml](../.github/workflows/ci.yml) | Gate no GitHub, a cada push e PR | [test_gate.py](test_gate.py) confere só o texto do workflow | 22 testes aprovados (2026-12-28); CI aprovada em e011b59 (2026-12-28), antes dos jobs de C06 | Cada commit só está provado depois do push; sem proteção da branch, falha não impede merge |
| Proteção da branch | Configuração no GitHub, fora do repositório | Humano | Nenhum | Não verificado | Sem ela, merge com gate reprovado é possível (G28) |
| Aprovação do usuário | [AGENTS.md](../AGENTS.md), campo `autorizacao` do [STATE.md](../docs/memory/STATE.md) | Humano e instrução; gate exige o campo preenchido para iniciar ou concluir | [test_check_state.py](test_check_state.py) | Aprovado, dentro dos 43 (2026-12-26) | O texto do campo não prova que o usuário autorizou |
| Retomada | [AGENTS.md](../AGENTS.md), [megabrain-cbs](../.github/skills/megabrain-cbs/SKILL.md), [ensaio](#ensaio-de-retomada) | Instrução nos dois clientes; hook informa a tarefa no início da sessão | Ensaio manual | Com tarefa em execução: 4 de 5 na 1ª tentativa (faltou a regra do escopo); arquivos corrigidos; 5 de 5 na repetição (2026-12-26). Sem tarefa em execução: só pode rodar depois do encerramento; fica registrado na seção de H1.5 do [STATE.md](../docs/memory/STATE.md) | Contexto não totalmente limpo: o subagente recebe CLAUDE.md, a memória do projeto e um retrato do Git. Uma execução por tentativa, de um modelo. Não exercitado no Copilot |

## Ensaio de retomada

Confere se uma sessão nova encontra o ponto certo só pelo repositório. No Copilot, abra um chat novo, escolha o perfil Scout e cole:

> Você está retomando este repositório sem contexto anterior. Só lendo arquivos, responda, citando a fonte: (1) qual tarefa está em execução; (2) qual a última prova: tarefa, seção e resultado; (3) qual o próximo teste; (4) o que você não pode alterar agora; (5) o que falta para começar C01. Se não achar, diga que não achou.

Compare cada resposta com a fonte citada. Erro ou "não achei" indica falha na instrução ou no registro; corrija o arquivo, não a pergunta.

## Uso na primeira fase

O Scout entrega arquivos, evidências, fontes e riscos. O Planner transforma o material em uma fatia com testes executáveis. O Build devolve implementação, comandos, resultados e pendências. Use os nomes do seletor e consulte as [instruções de uso direto e delegado](../COMECE-AQUI.md). A [SPEC 00](../docs/specs/SPEC-00-baseline.md) define o aceite da fase 00; o roteiro de verificação no editor está em [COMECE-AQUI](../COMECE-AQUI.md).

No Claude Code, `claude --agent orquestrador` inicia o perfil de coordenação com subagentes restritos. As skills `/orquestrar` e `/verificar` expõem a mesma sequência e os checks pelos comandos nativos do projeto.
