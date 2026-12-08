# Apuração Assistida CBS

Harness de desenvolvimento para GitHub Copilot no VS Code. Inclui uma demonstração navegável de conciliação de débitos da Receita com dados SAP sintéticos. Use as oito fases para evoluir a demo até as consultas oficiais, o upload de Excel/CSV e a conciliação fiscal.

## Rodar localmente

Requer Docker Desktop ou Docker Engine com Compose v2. Na raiz extraída:

```bash
docker compose up --build -d
docker compose ps
curl -fsS http://127.0.0.1:8080/api/ready
```

Abra [http://127.0.0.1:8080](http://127.0.0.1:8080). A migration inicial roda antes do serviço Prisma. O comando de readiness retorna 200 após uma consulta ao banco. Se a primeira chamada retornar 503, aguarde a inicialização e confira `docker compose logs migrate persistence api`. Para encerrar e preservar o volume, use `docker compose down`. Os valores locais da configuração servem à demonstração. Se quiser mudar porta ou segredos de teste, copie `.env.example` para `.env` e ajuste. Para senhas do banco neste Compose, use caracteres seguros para URLs ou adapte a construção de `DATABASE_URL`.

| Serviço | Responsabilidade |
| --- | --- |
| Web | React, TypeScript, Vite, Tailwind, shadcn, TanStack Table e Recharts |
| API | Python/FastAPI, normalização e regra determinística da demo |
| Persistência | Serviço privado TypeScript/Fastify, Prisma 7 e migrations |
| Banco | PostgreSQL 17 em rede interna |

A interface tem as rotas `/conciliacoes` (painel sobre a fixture, marcado como Demonstração), `/relatorios` (cobertura real de `/api/v1/cobertura`) e `/configuracoes/empresas`, `/configuracoes/chaves`, `/configuracoes/usuarios` e `/configuracoes/sistema`; `/empresas` e `/usuarios` redirecionam. O dashboard inicial usa fixtures locais e a primeira migration prepara os registros técnicos de sincronização. O starter tem modo demo explícito e roda via loopback. Upload real Excel/CSV, integração Receita, regras fiscais definitivas, resolução de divergências e autenticação corporativa têm as próprias fases de entrega.

## Usar a harness

Abra [COMECE-AQUI.md](COMECE-AQUI.md) para configurar Copilot no VS Code ou Claude Code e começar com Scout, Planner e Build. O [índice da harness](harness/README.md) liga diretamente aos hooks, gates e skills. As regras canônicas ficam em `AGENTS.md`; `CLAUDE.md` e `.claude` expõem a mesma arquitetura a modelos Claude.

## Validar sem Docker

Requer Node.js 24, Python 3.12 e uv compatível com o lockfile. Rode na raiz:

```bash
python harness/verify.py
uv run --locked --project apps/api ruff check apps/api
uv run --locked --project apps/api pytest -q apps/api/tests
npm ci
npm run check:persistence
npm run build:web
npm test -w @cbs/web
```

`npm test -w @cbs/web` roda os testes puros da interface (dinheiro em centavos, estado na URL, rotas e perfis, adaptadores da demonstração e da cobertura) com `node --test`, sem dependência nova.

Para executar a interface com API sem persistência, use dois terminais.

```bash
uv run --locked --directory apps/api uvicorn cbs.main:app --host 127.0.0.1 --port 8000
```

```bash
npm run dev -w @cbs/web
```

Abra [http://127.0.0.1:5173](http://127.0.0.1:5173). Nesse modo `/api/ready` retorna 503 se a persistência não foi configurada. O dashboard sintético continua disponível. O CI inclui o smoke dos containers.
[Resultados da validação](docs/VALIDACAO.md)

## Organização

| Local | Conteúdo |
| --- | --- |
| `.github`, `harness`, `.vscode` | Agentes, skills, instruções, MCPs, hooks, gates e CI |
| `docs/specs` | Fases 00–07 com entregas e critérios de aceite |
| `docs/research`, `docs/decisions`, `docs/memory` | Fontes, decisões e retomada |
| `contracts`, `fixtures` | Contratos de integração e amostras sintéticas |
| `apps`, `compose.yaml` | Código inicial e orquestração local |
