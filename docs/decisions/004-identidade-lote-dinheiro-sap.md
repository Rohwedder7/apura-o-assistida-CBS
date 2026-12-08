# ADR 004 · Identidade do lote, dinheiro e evidência SAP

Status: proposta da SPEC 01A, aguardando revisão do solicitante e validação fiscal da granularidade.

## Decisão

- **Escopo.** Um lote oficial (`SourceBatch`) pertence a `environment` (`demo`, `homologacao`, `producao`), `baseCnpj` (raiz com 8 caracteres `[0-9A-Z]`, guardada como texto) e `origin` (`RFB_` + feed da `SyncRequest`). Escopo, raiz e origem precisam coincidir com a `SyncRequest` informada. Toda consulta exige o escopo completo, e um ID com escopo divergente responde 404.
- **Identidade.** `UNIQUE(environment, baseCnpj, origin, sha256)`. `sha256` é o hash do bruto em hex minúsculo com 64 caracteres. Gravar o mesmo bruto de novo no mesmo escopo devolve o mesmo ID (`201` na criação e `200` com `created: false` depois), mesmo quando outra `requestId` o reenvia. Um escopo distinto recebe identidade independente. Cada `requestId` tem no máximo um lote (`REQUEST_HAS_BATCH`).
- **Versão.** `version` sequencial por escopo e origem, `UNIQUE(environment, baseCnpj, origin, version)`. Ela é atribuída como `max + 1` dentro de uma transação que serializa o escopo com `pg_advisory_xact_lock(727002, hashtext(escopo))`. Falhas desfazem a transação e não consomem versão. A violação residual de unicidade (P2002) é tratada como repetição e relida.
- **Itens e dinheiro.** `SourceBatchItem(batchId, ordinal, itemKey, amount)` com `UNIQUE(batchId, ordinal)`. `itemKey` é `VARCHAR(64)` em texto (preserva zeros à esquerda) e `amount` é `NUMERIC(18,2)` anulável. Na fronteira, o valor viaja como string com exatamente duas casas (`^-?\d{1,16}\.\d{2}$`). O FastAPI aceita `Decimal` ou texto com até duas casas e normaliza para `"80.10"`. Número JSON, `float` e `int` são rejeitados. No TypeScript o valor passa por `Prisma.Decimal` e sai com `toFixed(2)`. O POST aceita até 500 itens e 256 KB por chamada.
- **Coerção.** O ajv do Fastify roda com `coerceTypes` e `removeAdditional`, transformando `123456.78` em string e descartando campos extras sem aviso. As rotas novas usam `preValidation` com checagem estrita de tipos e propriedades antes do ajv. As rotas antigas não foram alteradas.
- **Bruto.** `rawRef` é uma referência interna relativa (`[A-Za-z0-9._/-]`, sem esquema, query, barra inicial ou `..`). Uma URL assinada nunca é gravada. `rawBytes` guarda o tamanho.
- **SAP.** `SapImport` tem identidade própria: `UNIQUE(environment, baseCnpj, layoutVersion, sha256)` e versão por escopo e layout (lock 727003). Não tem FK para `SyncRequest` e não usa tíquete federal fictício. O mesmo hash em um lote oficial não colide com ele.

## Migration `202612040002_lote_escopo_versao`

Ela é aditiva e atômica. O Prisma envia o script inteiro em uma transação implícita; `BEGIN/COMMIT` explícitos foram descartados porque escondem a mensagem original do erro. A migration preenche escopo e origem a partir da `SyncRequest`, converte `sha256` para minúsculas e numera `version` por `capturedAt, id`. Se houver duplicidade de (escopo, hash), aborta com `RAISE EXCEPTION` e nunca apaga nem desduplica linhas.

**Recuperação quando a guarda aborta.** O esquema e os dados permanecem intactos, e o Prisma registra a tentativa como falha. Revise os lotes duplicados com o responsável fiscal, corrija os dados por procedimento aprovado, execute `prisma migrate resolve --rolled-back 202612040002_lote_escopo_versao` e reaplique `prisma migrate deploy`.

**Rollback manual depois de aplicada.** Primeiro faça backup com `pg_dump`. As colunas novas e as tabelas `SourceBatchItem`/`SapImport` serão perdidas. A normalização de `sha256` para minúsculas não é revertida.

```sql
BEGIN;
DROP TABLE "SourceBatchItem";
DROP TABLE "SapImport";
DROP INDEX "SourceBatch_environment_baseCnpj_origin_sha256_key";
DROP INDEX "SourceBatch_environment_baseCnpj_origin_version_key";
ALTER TABLE "SourceBatch" DROP COLUMN "environment", DROP COLUMN "baseCnpj", DROP COLUMN "origin",
  DROP COLUMN "version", DROP COLUMN "rawRef", DROP COLUMN "rawBytes";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '202612040002_lote_escopo_versao';
COMMIT;
```

## Consequências e pendências

- A versão conta por escopo e origem, não por competência. A janela e a competência entram em `RfbFactVersion` (02B), fora desta entrega.
- A fila e o lease (01B), `QuotaReservation`, o upload e parsing SAP, `SapLayout`/`SapRow` e a autorização por usuário estão fora desta entrega. O AT-04 continua pendente.
