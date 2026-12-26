# Decisões de configuração · Copilot e Claude Code

`AGENTS.md` é a fonte canônica das regras do projeto. `CLAUDE.md` importa esse arquivo; os perfis Copilot continuam em `.github` e os perfis Claude ficam em `.claude`. Mudanças de fluxo ou arquitetura devem ser refletidas nas duas superfícies, sem duplicar decisões no corpo dos agentes.

Os quatro papéis usam a mesma arquitetura nos dois destinos: Scout (Haiku) pesquisa, Planner (Sonnet) planeja, Build (Opus) implementa e Orquestrador (Sonnet) delega em sequência. No Copilot os IDs 5.5 são obrigatórios nos perfis; no Claude Code os aliases nativos seguem a versão autorizada para a conta. [Copilot](https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference) · [Subagentes Claude](https://code.claude.com/docs/en/sub-agents)

Copilot usa `.github/hooks/cbs.json` e o contrato `toolName`/`toolArgs`. Claude Code usa `.claude/settings.json` e os eventos com `tool_name`/`tool_input`. Ambos delegam a decisão de arquivos reservados a `harness/policy.mjs`; apenas o adaptador de entrada e saída varia. O `PreToolUse` Claude define `onFailure: "block"`, exigindo Claude Code 2.1.295 ou posterior para comportamento fail-closed. [Hooks Copilot](https://docs.github.com/en/copilot/reference/hooks-reference) · [Hooks Claude](https://code.claude.com/docs/en/hooks)

As sete skills CBS existem em `.github/skills` e são espelhadas em `.claude/skills`; o preflight exige conteúdo idêntico. Skills exclusivas de operação Claude (`orquestrar` e `verificar`) usam a infraestrutura do próprio cliente. As regras por caminho ficam em `.github/instructions` para Copilot e `.claude/rules` para Claude. [Memória Claude](https://code.claude.com/docs/en/memory) · [Skills Claude](https://code.claude.com/docs/en/skills)

`harness/verify.py` valida os dois destinos, `harness/gate.py qualidade` executa os testes dos dois adaptadores e os gates continuam independentes do provedor do modelo. O `/orquestrar` é apenas uma automação de passagem de contexto: não altera as fronteiras FastAPI/Prisma nem substitui aceitações fiscais.

O baseline técnico preserva Python/FastAPI, serviço privado TypeScript para Prisma oficial, Postgres e React com shadcn/TanStack/Recharts. O lock npm aplica override effect 3.22.6 no Prisma 7.10.1 conforme a correção upstream. [Advisory](https://github.com/advisories/GHSA-7589-6fvf-x4pw)

## Skills externas vendorizadas

As skills abaixo são instaladas no escopo do projeto em `.github/skills` e espelhadas byte a byte em `.claude/skills`. O [manifesto](../../third-party/skills-manifest.json) fixa origem, commit, licença, arquivos de apoio, hashes, patches e exclusões. O preflight valida a árvore completa, não só o `SKILL.md`.

| Origem | Skills instaladas | Uso principal |
| --- | --- | --- |
| Superpowers | `writing-plans`, `test-driven-development`, `systematic-debugging`, `verification-before-completion` | Planner/Build: plano, regressão, depuração e evidência final |
| Awesome GitHub Copilot | `pytest-coverage`, `javascript-typescript-jest`, `security-review`, `poka-yoke` | Python/pytest, TypeScript, revisão e invariantes |
| Prisma Skills | `prisma-cli`, `prisma-client-api`, `prisma-orm-setup`, `prisma-upgrade-v7` | Prisma 7, driver adapter PostgreSQL, CLI, queries e migração 6→7 |
| Figma MCP | wrapper `figma-design-to-code` | Carrega o skill oficial do MCP em runtime; prioriza o fluxPo Figma → código |
| shadcn/ui | `shadcn` | Componentes, composição, formulários, tema e CLI shadcn |
| Vercel Agent Skills | `vercel-react-best-practices`, `web-design-guidelines` | React/Vite, desempenho e revisão de interface |
| Anthropic Skills | `frontend-design` | Direção visual e acabamento, subordinados ao template CBS |
| UI UX Pro Max | `ui-ux-pro-max` | Dashboards, charts, UX, acessibilidade e design system local |

### Matriz por papel

| Papel | Seleção explícita |
| --- | --- |
| Scout | Leitura de `systematic-debugging`, `security-review`, Prisma, Figma, shadcn e skills visuais; coleta evidências sem executar scripts. |
| Planner | `writing-plans`, `test-driven-development`, `verification-before-completion`, `poka-yoke`, `security-review`, Prisma, Figma/shadcn e diretrizes UI para fechar aceite. O plano fica na resposta, não em arquivo externo. |
| Build | Todas as skills acima conforme a tecnologia da fatia, com os testes e gates existentes. |
| Orquestrador | `writing-plans` e `verification-before-completion` para passagem e controle; não implementa por meio da skill. |

Precedência: `AGENTS.md`, specs e ADRs → skills locais CBS → skill oficial carregada pelo MCP Figma → skills externas específicas do domínio. Skills externas não ampliam as ferramentas permitidas do papel. Em React, o projeto é Vite/SPA; recomendações específicas de Next.js/RSC são ignoradas. Em Prisma, as referências permanecem em v7/PostgreSQL e não autorizam upgrade para v8.

O upstream Figma não declara licença no commit fixado. Por isso o repositório não vendoriza texto do skill oficial: instala um wrapper original que carrega o recurso do MCP. UI UX Pro Max exclui seus seis companions de marketing/slides e os testes upstream; preserva dados, scripts de runtime e referências exigidos. O apoio `security-review/references/vuln-categories.md` substitui apenas uma amostra PEM por um marcador sintético para satisfazer o gate de segredos.

## Frontend e UI/UX (2026-12-05)

A camada de design foi adicionada sem criar agentes novos: ver [FRONTEND-HARNESS.md](FRONTEND-HARNESS.md) e [DESIGN.md](../../DESIGN.md).

## Modelo de ameaças (2026-12-25)

O [THREAT-MODEL.md](../../THREAT-MODEL.md) segue o formato publicado pela Cloudflare em [security-audit-skill](https://github.com/cloudflare/security-audit-skill/tree/ff8913ca900023b4b50b7d0db54fb9c321d7d29f), revisão `ff8913ca900023b4b50b7d0db54fb9c321d7d29f`, licença MIT (`Copyright (c) 2025-2026 Cloudflare, Inc.`).

- **Adotado:** nomes e ordem das oito seções, IDs estáveis, marcador de formato e teto de 250 linhas.
- **Local:** todo o texto, os estados (`vigente`, `proposto`, `lacuna`, `retirado`), a tabela de controles, a lista de obrigatórios e o verificador `harness/check_threat_model.py`.
- **Conferido em 2026-12-25:** a árvore dessa revisão não tem arquivo NOTICE e o README remete à LICENSE (MIT).
- **Não verificado:** se a Cloudflare aplica outro termo à documentação; nada nessa revisão indica isso.
- Nenhum texto, skill, script ou agente externo foi copiado, instalado ou executado. O resultado não é auditoria da Cloudflare nem certificação. O manifesto de `third-party` cobre só skills, por isso a origem fica registrada aqui.
