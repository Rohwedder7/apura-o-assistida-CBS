# ADR 006 · Cota de abertura, intenção persistida e acompanhamento do tíquete da Receita

Status: proposta da SPEC 02A, aguardando revisão do solicitante. Nenhuma aprovação fiscal decorre desta decisão. Todo o fluxo usa transporte simulado (`rfb.simulado.invalid`); nenhuma chamada à Receita foi feita.

## Contexto

A [SPEC 02A](../specs/SPEC-02A-consulta-rfb.md) pede abertura de consulta com cota, tíquete persistido, ETA desconhecida sem loop ativo e nenhuma repetição cega depois de um POST com desfecho incerto (AT-07 em [aceite](../specs/referencias/aceite-e-operacao.md)). O [ADR 005](005-jobs-lease.md) criou a fila de jobs com lease e fencing e disse que `SyncRequest` ficaria inalterada; esta decisão registra a exceção.

Achados que moldam a decisão: nenhum código criava `SyncRequest`; `Job.syncRequestId` é `UNIQUE`, então um único job cobre abertura, polling e espera; a Receita (contrato público em [contracts/rfb-endpoints.json](../../contracts/rfb-endpoints.json)) não lista tíquetes, então um POST sem resposta não pode ser reconciliado automaticamente.

## Decisão

- **D1 · Reserva no serviço TypeScript.** Tabela `QuotaReservation` (migration `202612040004_cota_sync_estados`), bucket `(environment, credentialRef, feed, bucketDate)`. `POST /internal/v1/syncs/:jobId/open-intent` toma `pg_advisory_xact_lock(727004, hashtext(bucket))`, trava o job (`lockJobForPromotion` + `leaseHolds`) e a `SyncRequest` (`FOR UPDATE`), conta o bucket e, havendo espaço, insere o slot `RESERVED` e grava `ABRINDO` no mesmo commit. A criação usa também `pg_advisory_xact_lock(727005, hashtext(ambiente|credencial|chave))`, sempre antes do lock do bucket (sem ciclo). Locks 727001–727003 intactos.
- **D2 · Fuso e limite.** `CBS_QUOTA_TZ` (padrão `America/Sao_Paulo`, validado no boot pelo runtime e por formato) define o dia do bucket, calculado com `now()` do banco; cada reserva grava `quotaTz`. `CBS_QUOTA_DAILY_LIMIT` padrão 2, teto 4 pelo `CHECK slot BETWEEN 1 AND 4`. Ambos PENDENTES de homologação com a Receita.
- **D3 · Reserva só no worker, imediatamente antes do POST.** O `POST /api/v1/sincronizacoes` faz checagem de leitura: responde `429 QUOTA_EXHAUSTED` se `reservas do dia + solicitações em SOLICITADA` já atingem o limite ou se o bucket está suspenso. Contar as pendentes torna a resposta previsível (3 POSTs com limite 2 → 202, 202, 429); a garantia continua sendo a reserva atômica.
- **D4 · Slots nunca voltam.** Desfecho grava `ACCEPTED`, `UNCERTAIN` ou `REJECTED`. `429` remoto grava `suspendedUntil` na reserva rejeitada e bloqueia novas aberturas do bucket (inclusive criação) até esse instante.
- **D5 · Estados.** `CHECK` em `SyncRequest.state`: `SOLICITADA`, `ABRINDO`, `COTA_ESGOTADA`, `ABERTURA_INCERTA`, `PENDENTE`, `EM_PROCESSAMENTO`, `CONCLUIDA`, `ERRO`, `EXPIRADA` e os legados `DONE` e `PENDING` (ambos existem na base anterior e nos testes 01A/01B; o plano citava só `DONE`). Tíquete obrigatório em `PENDENTE`/`EM_PROCESSAMENTO`/`CONCLUIDA` (com `remoteOpenedAt`), nulo em `ABERTURA_INCERTA`; `ERRO` exige `errorCode`.
- **D6 · Colunas novas em SyncRequest (exceção ao ADR 005).** `etaSeconds INT NULL` (≥ 0; `−1` da Receita vira NULL), `errorCode VARCHAR(64) NULL` (`^[A-Z0-9_]{1,64}$`) e `remoteOpenedAt TIMESTAMPTZ NULL` (base do prazo de 240 min).
- **D7 · Só demo.** `homologacao`/`producao` no contrato público = `422 AMBIENTE_NAO_SUPORTADO`.
- **D8 · Escopo na leitura.** `GET /api/v1/sincronizacoes/{jobId}?environment&baseCnpj`; fora do escopo = 404, sem escopo = 422. O GET nunca abre consulta.
- **D9 · Um caminho de código.** `RfbClient` recebe `httpx.AsyncBaseTransport`. O simulador é um `MockTransport` determinístico que só aceita `rfb.simulado.invalid`. Modo real sem `CBS_RFB_REAL_ENABLED=true` levanta `RfbRealDisabled`; ligado, o `TokenProvider` real levanta `NotImplementedError`. O compose não define a flag e o worker fica só na rede `interno` (`internal: true`).
- **D10 · Sem webhook.** Corpo sempre `{"urlRetorno":""}`.

### Máquina de estados (transições sob lease)

`POST /internal/v1/syncs/:jobId/transition` aplica uma tabela única por `UPDATE` condicional (`state = ANY(origem)`); fora dela = `409 TRANSITION_NOT_ALLOWED` e nada muda. Atrasos de reagendamento são limitados no servidor a 30..300 s com `now()` do banco; reagendamento planejado não consome tentativa (`attempts − 1`), então `maxAttempts = 64` mede só quedas e falhas.

| Origem | Outcome | Destino | Reserva | Job |
| --- | --- | --- | --- | --- |
| ABRINDO | OPENED {ticket, etaSeconds, delaySeconds} | PENDENTE, grava tíquete e `remoteOpenedAt` | ACCEPTED | QUEUED, `checkpoint.polls = 0` |
| ABRINDO | ABERTURA_INCERTA | ABERTURA_INCERTA | UNCERTAIN | FAILED `ABERTURA_INCERTA`, não retryable |
| ABRINDO | OPEN_REJECTED {errorCode} | ERRO | REJECTED | FAILED, não retryable |
| ABRINDO | RATE_LIMITED {retryAfterSeconds} | COTA_ESGOTADA | REJECTED + `suspendedUntil` | QUEUED em `suspendedUntil` |
| PENDENTE, EM_PROCESSAMENTO | POLLED {situacao, etaSeconds?, delaySeconds} | situação informada | — | QUEUED, `polls + 1` |
| PENDENTE, EM_PROCESSAMENTO | SITUACAO_CONCLUIDA | CONCLUIDA | — | QUEUED emendado pela ADR 007: `step = AGUARDA_DOWNLOAD`, elegível imediatamente |
| PENDENTE, EM_PROCESSAMENTO | SITUACAO_ERRO {errorCode} | ERRO | — | FAILED |
| PENDENTE, EM_PROCESSAMENTO | SITUACAO_EXPIRADA {remoteErrorCode?} | EXPIRADA (`RFB_SITUACAO_EXPIRADA`); `remoteErrorCode` saneado desde a SPEC 02G | — | FAILED |
| PENDENTE, EM_PROCESSAMENTO | DEADLINE_EXCEEDED (só após 240 min) | ERRO (`RFB_PROCESSAMENTO_EXCEDIDO`) | — | FAILED |

No open-intent sem espaço ou com bucket suspenso: `409 QUOTA_EXHAUSTED` com `nextEligibleAt` e, no mesmo commit, `COTA_ESGOTADA` e job devolvido à fila para o início do próximo dia do fuso + 60 s (ou para o fim da suspensão), com o lease solto e sem POST. Tíquete repetido para a mesma credencial = `409 TICKET_CONFLICT` (o worker registra `ABERTURA_INCERTA`).

### Recuperação

- Worker caído com `ABRINDO`: o próximo claim encontra a intenção sem desfecho e grava `ABERTURA_INCERTA` sem POST.
- Worker caído durante o polling: o próximo claim consulta de novo pelo mesmo tíquete gravado.
- `COTA_ESGOTADA` reabilita no próximo bucket (ou ao fim da suspensão) pelo próprio `nextAttemptAt` do job.
- Falha ao consultar a situação usa o `fail` retryable da 01B (backoff 30 s–15 min), limitado por `maxAttempts`.
- O worker só reclama `kinds = ["SYNC_FEED"]`; a soma dos timeouts do transporte (21 s) fica abaixo da metade do lease (60 s).

### Limitação do achado 3 (ABERTURA_INCERTA)

Sem listagem de tíquetes na Receita, `ABERTURA_INCERTA` é terminal para a automação e acionável para uma pessoa: o slot fica consumido, o job vira `FAILED/ABERTURA_INCERTA` não retryable e a intenção (solicitação, slot, horário) fica preservada para investigação. Uma nova solicitação exige outra `Idempotency-Key` e conta cota normalmente. Anexar tíquete manualmente está fora desta entrega.

### Limite de 4 falhas seguidas (2026-12-17, autorizado pelo usuário)

Uma consulta (`SYNC_FEED`) é encerrada na **4ª falha seguida**, sem retomada automática. Na prática isso substitui o teto de `maxAttempts = 64` e a espera de até 48 h no download como limite de repetição; `maxAttempts` continua 64 como teto de segurança e não foi alterado. O contador fica em `Job.checkpoint.falhas` (sem migration; job antigo sem a chave começa em 0) e é mantido só pela persistência (`jobs.ts`, `syncs.ts`).

- **Conta +1:** `fail` retentável; claim que retoma job `RUNNING` com lease vencido (com 3 já contadas, o claim abandona: `JOB_ABANDONED`); `DOWNLOAD_RETRY`, exceto `RFB_HOST_DOWNLOAD_NAO_CONFIRMADO`; `RATE_LIMITED`; `POLLED` com HTTP 429.
- **Zera:** `OPENED`, `POLLED` sem 429 e `SITUACAO_CONCLUIDA`.
- **Neutro:** espera de host não autorizado (ação humana, janela de 48 h), cota diária no `open-intent` e espera do orçamento de token (`fail` com `adiarAte`: volta à fila em `GREATEST(adiarAte, now() + 30 s)`, teto de 1 dia, `attempts − 1`).
- **Encerramento (`encerrarSolicitacao`).** Todo `SYNC_FEED` que termina `FAILED` encerra a solicitação na mesma transação: `SOLICITADA`/`COTA_ESGOTADA`/`PENDENTE`/`EM_PROCESSAMENTO` → `ERRO`; `CONCLUIDA` continua `CONCLUIDA` com o código; `ABRINDO` → `ABERTURA_INCERTA` e reserva `RESERVED` → `UNCERTAIN` (nunca repetir o POST); `nextAttemptAt` nulo. O código da solicitação é `RFB_TENTATIVAS_ESGOTADAS` quando o limite estourou, senão o do próprio desfecho; `Job.errorCode` mantém a causa. Isso também corrige a solicitação que ficava `SOLICITADA` (ocupando a cota pendente) depois de um `fail` não retentável e a que ficava `ABRINDO` depois de `JOB_ABANDONED`.
- **Eventos:** na 4ª falha, `CONSULTA_ESTADO` `RFB_TENTATIVAS_ESGOTADAS` (`FALHA`, origem `persistence`) e `JOB_FALHOU` com a causa.
- **Orçamento de tokens (2/h).** O `rfb-worker` recebe o horário de liberação do banco (`nextEligibleAt`). Abertura cuja liberação passa dos 15 min da confirmação humana é encerrada no próprio claim com `LOCAL_REJECTED` `RFB_TOKEN_COTA_ENCERRADA` e `liberaEm` (gravado em `SyncRequest.nextAttemptAt` e devolvido pela visão e pela lista), sem requisição; dentro do prazo, `fail` com `adiarAte`. Sem horário, o comportamento é o anterior (retentável), agora limitado pelas 4 falhas.

## Riscos residuais

- Nomes dos campos da Receita (`tiqueteSolicitacao`, `tEASegundos`, `situacao`, `codigoErro`) conferidos nas páginas oficiais de 11/12/2026 (SPEC 02G); a situação 1.4 envia `codigoErro` também em `EXPIRADA` e não lista `tEASegundos`.
- O guia comum 1.2 confirma 4 por dia, por credencial e por API, reinício à meia-noite (00:00) e DARF fora da cota; o fuso não é publicado (`America/Sao_Paulo` segue suposição) e a política local de 2 coletas/dia na demonstração é decisão do projeto.
- 240 min: o guia diz "situação de erro" e a página de situação exemplifica `EXPIRADA`; `DEADLINE_EXCEEDED` encerra sem GET final (SPEC 02G, lacuna 1).
- Lease vencido com tentativas esgotadas vira `JOB_ABANDONED` (01B). Desde 2026-12-17 a solicitação em `ABRINDO` passa a `ABERTURA_INCERTA` (reserva `UNCERTAIN`) na mesma transação; a investigação continua manual.
- O token da Receita vive só na memória do `rfb-worker` (nunca é persistido): recriar o container descarta o token e o próximo passo pede outro, gastando o orçamento de 2/h.
- O estacionamento de 47 h e `DOWNLOAD_NAO_IMPLEMENTADO` foram substituídos pela ADR 007. A migration 0005 acorda jobs legados já estacionados.
- O índice único parcial `QuotaReservation_requestId_live_key` (uma reserva não rejeitada por solicitação) não aparece no `schema.prisma`; o `migrate diff` do Prisma o ignora (sem drift), então ele só existe na migration.
- O httpx registra URLs em INFO; `cbs.rfb` eleva `httpx`/`httpcore` para WARNING para que raiz e tíquete não entrem em log.

## Recuperação da migration

A migration roda na transação implícita do Prisma. A guarda aborta com `RAISE EXCEPTION` (só a contagem) se houver estado fora de D5, sem reescrever linhas. Se falhar: corrigir os dados e `prisma migrate resolve --rolled-back 202612040004_cota_sync_estados`.

Rollback manual (testado em `apps/persistence/test/migration.db.test.mjs`, script em [rollback-0004.sql](../../apps/persistence/test/fixtures/rollback-0004.sql)):

1. `pg_dump` da base.
2. Tratar linhas em estados da 02A (o código da 01B não os conhece).
3. `DROP TABLE "QuotaReservation"`; remover os CHECKs `SyncRequest_*_check` da 0004 e as colunas `etaSeconds`, `errorCode`, `remoteOpenedAt`.
4. `DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612040004_cota_sync_estados'`.
