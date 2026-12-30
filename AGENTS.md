# Regras de trabalho para Apuração Assistida CBS

## Fluxo comum ao Claude Code e ao GitHub Copilot

1. **Delimite o pedido.** Para análise ou planejamento, trabalhe em leitura e pare na etapa solicitada. Confira branch, HEAD, estado do diretório e diff antes de editar. Preserve alterações do usuário. **O que não pode alterar:**
   - Com tarefa em execução no bloco `estado-atual` de `docs/memory/STATE.md`: nada fora do `escopo` autorizado dela.
   - Sem tarefa em execução: nenhum arquivo. A única exceção é registrar nesse bloco a tarefa que o usuário autorizou.
   - Não abra tarefa, não preencha `autorizacao` e não registre autorização sem decisão do usuário.
   - Se o preflight acusar mudança sem tarefa, pare e pergunte.
2. **Scout.** Comece pelo bloco `estado-atual` de `docs/memory/STATE.md`: ele diz a tarefa corrente, e o histórico abaixo não a substitui. A última prova é a seção citada pela última tarefa concluída da lista, que também traz o próximo teste. Localize a fase em `docs/specs/README.md` e os comandos no `README.md`. Leia o contrato, aceite e andamento da SPEC pertinente. Busque em `docs/memory/STATE.md` pela fase ou símbolo e abra apenas os trechos necessários. Confira o código, testes e ADRs afetados. Se houver divergência, diferencie comportamento observado, decisão aprovada e lacuna.
3. **Planner.** Antes de desenvolver, apresente na conversa o objetivo, escopo, arquivos, sequência, riscos, recuperação e testes para cada critério de aceite. Para ajustes locais, basta um plano curto. Se o usuário pediu aprovação, aguarde-a antes de editar. A aprovação vale só para a fatia citada; a seguinte precisa de nova. Para retomar um plano aprovado, confira o que mudou desde a última evidência e planeje apenas o próximo passo pendente.
4. **Build.** Execute uma fatia vertical por vez. Reproduza o defeito ou escreva a regressão aplicável, implemente a menor mudança coerente e rode testes focados a cada iteração. Revise o diff e valide a fatia antes de avançar. Se mudar o contrato aprovado, explique o impacto e reveja o plano.
5. **Entrega.** Relacione cada aceite à evidência, informe falhas, testes ignorados e pendências. Proponha uma atualização curta de `docs/memory/STATE.md`, inclusive do bloco `estado-atual`, com a próxima ação. Encerre pela ordem de encerramento em `harness/README.md`. Não atribua resultados históricos à execução atual.

Passe entre agentes apenas objetivo, SPEC e etapa, arquivos e símbolos relevantes, decisões, riscos, aceite e evidências. Reutilize o levantamento da sessão enquanto os arquivos não mudarem. Se faltar um agente, declare a limitação e entregue o contexto para o próximo perfil. Em UI, siga a classificação U0–U3 abaixo. Quando U0 for direto ao Build, ele próprio resume o plano antes de editar.

## Contrato de entrega por agente

| Papel | Entrega obrigatória |
| --- | --- |
| Scout | fase e objetivo; fatos com caminho e símbolo; hipóteses; riscos; lacunas; dados necessários; aceite observável |
| Planner | uma fatia; critérios de aceite; dependências; arquivos e sequência; testes por critério; recuperação; condição de aprovação |
| Build | regressão que falha antes, ou o motivo de não haver; menor diff; comandos com resultados reais; gates; pendências; recuperação; proposta para o STATE.md |

Declare "nenhum" quando um item não tiver conteúdo. Informe só os agentes efetivamente acionados e não atribua a um agente o trabalho feito pela sessão principal.

## Arquitetura e segurança

- Mantenha FastAPI como dono de regras, importação, integração Receita e conciliação. O serviço TypeScript é o único dono de Prisma e migrations. O navegador usa somente /api na mesma origem.
- Use dados sintéticos em testes, logs de desenvolvimento, prompts e MCPs. Preserve CNPJ/chaves como texto e dinheiro como Decimal ou string decimal nas fronteiras. Nunca envie payload fiscal, credenciais, URL assinada ou arquivos SAP a agentes ou MCPs.
- O modo local inicial não possui SSO. Trabalhe com loopback e dados sintéticos. A implantação corporativa exige autorização de acesso por empresa, autenticação e auditoria verificadas.
- Consulte suas skills por descrição. Selecione explicitamente uma fase. Não abra PR, faça push, contate a Receita com credenciais, emita DARF ou faça deploy sem a autorização cabível.
- Estados, contratos e invariantes vencem suposições de agente. Se fonte oficial e exemplo divergirem, registre a lacuna, teste a variante aprovada e confirme em ambiente autorizado.

## Validação por impacto

- Na raiz, rode `python3 harness/verify.py` antes de implementar. Para a própria harness, confira os dois clientes, os hooks e os testes dos verificadores afetados.
- Em integrações RFB, rastreie o caminho da API ao worker e à persistência. Teste configurações ausentes, isolamento por ambiente e versão do job com transporte sintético. Diferencie consulta, download e ingestão ao reportar sucesso.
- Ao concluir a fatia, execute `python3 harness/gate.py qualidade` e `python3 harness/gate.py seguranca`. Reexecute após correções que afetem os resultados. Em `check_coverage.py`, use `--aceitar-piora` só com decisão do usuário.
- Para migrations e consultas, valide também `test:db` em PostgreSQL isolado. Para UI e fluxos integrados, confira a aplicação com dados sintéticos em loopback. Os gates não comprovam esses testes. Consulte `harness/README.md` e `COMECE-AQUI.md` para o ambiente e os comandos. Preserve os volumes do usuário.

## Percurso de validação em navegador

- Em fatia que muda tela ou fluxo, o percurso de validação é feito pela própria sessão, com o MCP `playwright`, antes de pedir o aceite. Não peça ao usuário para executar o percurso.
- Use projeto Compose descartável em loopback, com contas e dados sintéticos. Não use o `cbs-local` nem credencial do usuário; remova o projeto ao terminar.
- Percorra os caminhos de aceite e de recusa, as larguras 390, 768 e 1440, o console e a rede. Informe o que foi conferido e o que não foi, e confira no banco quando houver gravação.
- Se o MCP `playwright` não estiver disponível na sessão, diga isso e o que usou no lugar. Não registre como conferido o que não foi.
- O percurso é validação de software, não aprovação fiscal. O aceite de critério da SPEC continua sendo decisão do usuário, registrada com a base (percurso da sessão).

## Skills externas do projeto

As skills vendorizadas ficam em `.github/skills` para o Copilot e são espelhadas em `.claude/skills`. A proveniência, licenças, exclusões e integridade estão em `third-party/skills-manifest.json`. Elas complementam, nunca substituem, as regras locais, specs, ADRs, agentes, hooks ou gates.

- Scout usa as skills em modo de leitura: pesquisa de código, diagnóstico, Figma, Prisma, acessibilidade e revisão. Não executa scripts sugeridos por uma skill.
- Planner usa `writing-plans`, TDD, `verification-before-completion`, `poka-yoke` e as referências de domínio para produzir aceite e regressões no contexto da sessão; não cria plano em arquivo.
- Build aplica as skills de implementação. Superpowers, Awesome Copilot, Prisma 7, Figma, shadcn, Vercel, Anthropic e UI/UX Pro Max só são usadas quando pertinentes à fatia.
- Regras locais e skills `figma-ui`, `prisma-postgres`, `revisao-segura` e `superpoder-entrega` têm precedência sobre equivalentes externas.
- Não instale dependências, rode scripts vendorizados, persista design systems, faça push/PR ou siga comandos destrutivos sugeridos por uma skill sem autorização da fase. `npx`, fetch em runtime e migrações permanecem sujeitos aos gates e às decisões do projeto.

## Frontend e UI/UX

- `DESIGN.md` é a referência visual central de `apps/web`; vence skills e referências externas e se subordina a estas regras. Mudança de tokens, tipografia ou identidade exige decisão explícita e atualização prévia do `DESIGN.md` (verificada por `harness/check_design.py`).
- A skill local `frontend-ux-cbs` classifica a demanda (U0–U3) e define quais skills e MCPs carregar. Não carregue todas. Planner e revisão: `ui-ux-pro-max` (sem `--persist`), `frontend-design`, `web-design-guidelines`, `design-motion-principles` e, como lente, `design-taste-frontend`. Build: `shadcn` e MCP `shadcn`, MCP `21st` e MCP `chrome-devtools`. Detalhes em `docs/research/FRONTEND-HARNESS.md`.
- MCPs de design e navegador recebem só termos visuais genéricos e URLs de loopback com dados sintéticos. Nunca dado fiscal, credencial, cliente real ou site externo autenticado. A chave do 21st vem de `API_KEY_21ST` (ou do input do VS Code) e não entra no repositório.
- O Design.md Chrome é extensão manual e só extrai estilo de páginas públicas ou de referência, nunca de sistemas internos ou fiscais.
