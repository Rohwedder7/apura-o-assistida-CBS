# Regras de trabalho para Apuração Assistida CBS

- Comece por README.md, docs/specs/README.md e pela fase pedida. Abra contratos, ADRs e fontes da tarefa sob demanda. O estado revisado está em docs/memory/STATE.md.
- Siga este fluxo em cada fatia: esclarecer aceitação → planejar → escrever caso de regressão quando aplicável → implementar → revisar → coletar evidências → propor atualização de memória. Reveja o diff e os testes reais antes de marcar concluído.
- Mantenha FastAPI como dono de regras, importação, integração Receita e conciliação. O serviço TypeScript é o único dono de Prisma e migrations. O navegador usa somente /api na mesma origem.
- Use dados sintéticos em testes, logs de desenvolvimento, prompts e MCPs. Preserve CNPJ/chaves como texto e dinheiro como Decimal ou string decimal nas fronteiras. Nunca envie payload fiscal, credenciais, URL assinada ou arquivos SAP a agentes ou MCPs.
- O modo local inicial não possui SSO. Trabalhe com loopback e dados sintéticos. A implantação corporativa exige autorização de acesso por empresa, autenticação e auditoria verificadas.
- Consulte suas skills por descrição. Selecione explicitamente uma fase. Não abra PR, faça push, contate a Receita com credenciais, emita DARF ou faça deploy sem a autorização cabível.
- Estados, contratos e invariantes vencem suposições de agente. Se fonte oficial e exemplo divergirem, registre a lacuna, teste a variante aprovada e confirme em ambiente autorizado.
- Preflight: python harness/verify.py. Antes de entregar execute os checks relevantes do README e declare cada teste pendente separadamente.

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

Use Scout para pesquisa, Planner para planejar e Build para implementar. O Orquestrador pode delegar as etapas em sequência. Consulte COMECE-AQUI.md. O Build executa python harness/gate.py qualidade e python harness/gate.py seguranca antes de reportar a fatia concluída.
