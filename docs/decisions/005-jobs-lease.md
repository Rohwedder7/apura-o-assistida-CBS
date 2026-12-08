# ADR 005 · Fila durável de jobs, lease e fencing da promoção

Status: proposta da SPEC 01B, aguardando revisão do solicitante. Nenhuma aprovação fiscal decorre desta decisão.

## Contexto

A [SPEC 01B](../specs/SPEC-01B-jobs.md) pede jobs recuperáveis: intenção idempotente, reserva atômica, lease com expiração, progresso e promoção que um worker antigo não consegue concluir. O [ADR 004](004-identidade-lote-dinheiro-sap.md) definiu a identidade do lote oficial e o advisory lock `727002` por escopo.

## Decisão

- **Tabela própria.** `Job` é aditiva (migration `202612040003_job_fila`). `SyncRequest` não muda; a ligação é `Job.syncRequestId` opcional, `UNIQUE` e FK `ON DELETE RESTRICT`. Só `SYNC_FEED` aceita `syncRequestId`, e o escopo dela precisa coincidir com o do job.
- **Estados e tipos.** `state` em `QUEUED`, `RUNNING`, `SUCCEEDED`, `FAILED`; `kind` em `SYNC_FEED`, `SAP_IMPORT`, `RECONCILIATION`. CHECKs no banco: `version >= 0`, `0 <= attempts <= maxAttempts`, lease presente exatamente quando `RUNNING`, `finishedAt` exatamente nos terminais, `FAILED` sempre com `errorCode`, `errorCode ~ ^[A-Z0-9_]{1,64}$`, hashes em hex minúsculo.
- **Intenção idempotente.** `UNIQUE(environment, baseCnpj, kind, idempotencyKey)`. O hash é `sha256(canonical({payload, syncRequestId}))`, calculado no TypeScript (`src/canonical.ts`): chaves ordenadas por ponto de código, sem espaços, somente string, inteiro seguro, booleano, null, array e objeto. Repetição com o mesmo hash devolve o mesmo `jobId` (`201` e depois `200`); hash divergente = `409 IDEMPOTENCY_CONFLICT`. O vetor compartilhado com o Python está em `apps/persistence/test/fixtures/canonical-vectors.json`. O JSONB reordena chaves; o hash vem sempre da string canônica.
- **Claim atômico.** `UPDATE … FROM (SELECT … FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING`, com `now()` do banco. Elegível: `QUEUED` com `nextAttemptAt <= now()` ou `RUNNING` com `leaseUntil < now()` e `attempts < maxAttempts`. Antes do claim, lease vencido com tentativas esgotadas vira `FAILED/JOB_ABANDONED`. Sem advisory lock novo (727001–727003 intactos).
- **Fencing por versão.** `version` sobe no claim e em toda transição terminal; heartbeat, checkpoint e reenfileiramento não sobem. Heartbeat, checkpoint, complete e fail são `UPDATE` condicionais a `state='RUNNING' AND leaseOwner AND version AND leaseUntil > now()`; zero linhas = `409 LEASE_LOST`, inclusive para job terminal ou inexistente.
- **Backoff.** `fail` com `retryable` e tentativa restante volta a `QUEUED` com `nextAttemptAt = now() + LEAST(30 s × 2^(attempts−1), 15 min)`; caso contrário, `FAILED`.
- **Staging.** Só `step`, `checkpoint` (JSONB canônico ≤ 64 KB) e `stagingSha256`, gravados com lease vigente. Não há tabela de staging nesta entrega.
- **Promoção.** `POST /internal/v1/source-batches` aceita `lease: {jobId, owner, version}` opcional. Na mesma transação, depois do advisory lock `727002`, a linha do job é travada com `SELECT … FOR UPDATE` e conferida (`RUNNING`, owner, versão e `leaseUntil > clock_timestamp()`). O lote é gravado e o job concluído (`SUCCEEDED`, `result.batchId`, versão + 1) no mesmo commit. Falha de lease = `409 LEASE_LOST` sem gravar. Job já `SUCCEEDED` com o mesmo lote = `200 created:false`. Uma rejeição na transação (ex.: `REQUEST_HAS_BATCH`) desfaz tudo e deixa o job `RUNNING`. A resposta da 01A não muda.
- **Claim cross-scope.** O claim sem `environment`/`baseCnpj` é exceção explícita ao ADR 004 e só existe na rede interna, sob o token de serviço. As demais consultas exigem escopo (`GET /jobs/:id` responde 404 fora dele e nunca devolve payload nem checkpoint).
- **Erros e log.** Rotas de job respondem `{code, correlationId}` por `errorHandler` da própria rota; o `setErrorHandler` global não mudou. O `correlationId` vem do corpo (enqueue) ou do cabeçalho `X-Correlation-Id` no formato `^[A-Za-z0-9._:-]{1,64}$`; senão é gerado. Erro interno gera uma linha JSON no stderr com código, causa (código do driver), `correlationId` e rota, sem mensagem nem corpo. O banco guarda só `errorCode` e `retryable`. No FastAPI, `cbs/jobs.py` traduz o código para mensagem em pt-BR e o log registra só operação, jobId, código e `correlationId`.
- **Worker.** Nesta entrega o Python tem só o contrato (`cbs/jobs.py` e os métodos de `cbs/persistence.py`). Loop, serviço no compose e `QuotaReservation` ficam para a 02A.

## Riscos residuais

- O lease em `source-batches` é opcional; uma chamada sem lease continua gravando como na 01A. Torná-lo obrigatório para `SYNC_FEED` fica para a 02B.
- O `JSON.parse` do Fastify entrega `1.0` e `1e2` como inteiros; o TypeScript os canonicaliza como `1` e `100`. O cliente Python rejeita qualquer `float` antes de enviar.
- Na corrida residual de unicidade (P2002) com lease, o lote vencedor é devolvido com `200` e o job fica como estava; o worker deve reler o job antes de concluí-lo. Com o advisory lock e a trava da linha, esse caminho não foi observado nos testes.
- A expiração nos testes é simulada no banco (`leaseUntil = now() - 1 s`), sem medir relógio real entre hosts.

## Recuperação da migration

A migration só cria a tabela, na transação implícita do Prisma. Se falhar, nada fica aplicado; corrija a causa, execute `prisma migrate resolve --rolled-back 202612040003_job_fila` e reaplique `prisma migrate deploy`.

**Rollback manual depois de aplicada.** Faça antes um backup com `pg_dump`. Todos os jobs serão perdidos; os lotes já promovidos permanecem.

```sql
BEGIN;
DROP TABLE "Job";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612040003_job_fila';
COMMIT;
```

Depois do rollback, a readiness responde 503 até a migration ser reaplicada, porque a consulta verifica as colunas de `Job`.
