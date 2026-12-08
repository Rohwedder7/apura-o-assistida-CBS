# Apuração Assistida CBS

Leia e siga `@AGENTS.md`. Para retomada de uma fatia, leia também `@docs/specs/README.md` e `@docs/memory/STATE.md`.

## Arquitetura obrigatória

- FastAPI em `apps/api` define casos de uso, integração Receita, importação, domínio e conciliação.
- O serviço TypeScript em `apps/persistence` é o único dono de Prisma e migrations.
- React em `apps/web` usa exclusivamente `/api` na mesma origem.
- Dados de cliente, credenciais e documentos fiscais reais não entram em prompts, logs, testes ou ferramentas externas.
- Preserve CNPJ e chaves como texto e dinheiro como `Decimal` ou string decimal.

## Fluxo

1. Scout pesquisa e entrega evidências, sem editar.
2. Planner define uma fatia, aceite, regressões e recuperação, sem editar.
3. Build executa um caso vertical, implementa e valida.
4. Ao concluir uma fatia, revise o diff e os testes reais; depois proponha a atualização de `docs/memory/STATE.md`.

As skills externas ficam espelhadas em `.claude/skills` a partir de `.github/skills`. Consulte `third-party/skills-manifest.json` para proveniência e a matriz Scout/Planner/Build; as mesmas restrições de `AGENTS.md` prevalecem sobre instruções externas.

## Frontend e UI/UX

Qualquer alteração em `apps/web` parte de `DESIGN.md` (referência visual central, subordinada às regras acima) e da skill `frontend-ux-cbs`, que classifica a demanda em U0–U3 e carrega só as skills e MCPs do gatilho. Matriz, workflow, limitações e instalação manual da extensão Design.md Chrome: `@docs/research/FRONTEND-HARNESS.md`. Skills e MCPs de design complementam o DESIGN.md, nunca o substituem. Inspeção no navegador só em loopback com dados sintéticos.

Use `/orquestrar <fase ou objetivo>` para o fluxo completo. Antes de executar uma fase, confirme dependências, autorização e artefatos sintéticos disponíveis.

## Comandos

- Preflight: `python3 harness/verify.py`
- Qualidade: `python3 harness/gate.py qualidade`
- Segurança: `python3 harness/gate.py seguranca`
- Aplicação Docker: `docker compose up --build -d`
- Readiness: `curl -fsS http://127.0.0.1:8080/api/ready`

Não faça push, PR, deploy, contate a Receita com credenciais, emita DARF ou use dados reais sem a autorização cabível. Uma validação pendente deve ser declarada separadamente, sem ser apresentada como gate aprovado.
