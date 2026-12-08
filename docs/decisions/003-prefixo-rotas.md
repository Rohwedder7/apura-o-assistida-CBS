# ADR 003 · Prefixo das rotas públicas e internas

Status: proposta da SPEC 01A, aguardando revisão do solicitante.

## Contexto

As specs e [os contratos do projeto](../specs/referencias/contratos-do-projeto.md) citam `/api/v1/...`. O starter expõe `/api/health`, `/api/ready`, `/api/demo/dashboard`, `/api/auth/...` e `/api/companies`. O serviço Prisma usa `/internal/v1` em rede interna.

## Decisão

- Manter as rotas existentes do starter (`/api/health`, `/api/ready`, `/api/demo/dashboard`, `/api/auth/...`, `/api/companies`) como estão. Readiness e smoke Docker dependem delas.
- Toda rota pública nova do FastAPI nasce em `/api/v1/...`, conforme os contratos.
- O serviço TypeScript/Prisma continua em `/internal/v1/...`, acessível somente pela rede interna e com o token de serviço. A SPEC 01A adiciona ali `source-batches` e `sap-imports`.
- Nenhum código de rota pública muda na 01A. A 01A não expõe rota pública de lote.

## Consequências

- Convivem `/api/...` (legado do starter) e `/api/v1/...` (novo). A migração das rotas legadas exige nova decisão.
- Pendente para a 02A: confirmar que o proxy do `apps/web` (Vite em desenvolvimento e o servidor do container) encaminha `/api/v1/...` sem reescrita e que o navegador continua usando só a mesma origem.
