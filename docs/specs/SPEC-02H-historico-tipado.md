# SPEC 02H · Guardar o histórico tipado dos arquivos da Receita

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Gravar cada arquivo oficial da Receita também em tabelas tipadas, uma linha por registro (débito, crédito, DARF e composição), com todos os campos do schema, append-only e na mesma transação da promoção. O EAV atual (`SourceBatchItem` + `RfbFactVersion`) continua sendo a fonte de leitura; as tabelas novas são a base da leitura tipada da 04E. A 02H também sinaliza o empate divergente em `GET /api/v1/fatos-rfb`, registra o desvio de schema e prepara o backfill e o reprocessamento dos lotes em quarentena.

**Entrada.** [02F · versão vigente](SPEC-02F-vigencia.md), [02G · contratos de 11/12/2026](SPEC-02G-contratos-11-12.md) e [02D · contrato oficial](SPEC-02D-contrato-oficial.md).

**Rastreabilidade.** RF-05, RF-06, ADR 008 (vigência), ADR 013 (contrato oficial, divergência 5) e ADR 015 (Receita lida do banco). Decisões no [ADR 019](../decisions/019-historico-tipado-rfb.md). Nenhum cenário AT novo. Duas migrations aditivas (`202612200001_rfb_historico_tipado`, `202612200002_rfb_jobs_historico`). Sem UI.

**Pontos de partida no repositório.** apps/persistence/src/batches.ts, apps/persistence/src/coverage.ts, apps/persistence/src/rfbReads.ts, apps/persistence/src/syncs.ts, apps/persistence/src/server.ts (readiness), apps/api/cbs/rfb_oficial.py, apps/api/cbs/worker.py, apps/api/cbs/batches.py, apps/api/cbs/lotes_rfb.py, apps/api/cbs/syncs.py, contracts/schemas/rfb/oficial.

## Fora da 02H

- Troca da leitura (relatórios, snapshot, `fatos-rfb`, cobertura) para as tabelas novas: fica na **04E**.
- Botão ou tela na web, leitura pública do histórico tipado, remoção do EAV, saldo líquido, DARF (SPEC 07) e expurgo. O backfill e o reprocessamento têm só rotas ADMIN em `/api/v1/historico-rfb`, sem tela (o painel de recarga veio depois, em [Painel web do histórico](#painel-web-do-histórico-u1-posterior-à-s5)).

## Fatias

| Fatia | Conteúdo | Migration |
| --- | --- | --- |
| S0 | `conflitoVersao` em `rfb-facts` e em `GET /api/v1/fatos-rfb` | não |
| S1 | Tabelas tipadas, gatilhos, CHECKs, `historico?` no POST do lote com paridade, drift de ingestão, readiness e rollback | `202612200001` |
| S2 | Parser emite `historico`; worker faz escrita dupla; `CBS_RFB_HISTORICO_TIPADO=off` desliga | não |
| S3 | Backfill dos lotes já promovidos, com schemas antigos vendorizados | `202612200002` (CHECK dos kinds) |
| S4 | Reprocessamento dos lotes em quarentena por código da tabela 5.1, com correção das lacunas da cobertura | não |
| S5 | Leitura tipada vigente, pendências e paridade, ADR e documentação de operação | não |

## S0 · conflito em `fatos-rfb`

- **Persistência (`GET /internal/v1/rfb-facts`).** Mesma janela do `rfb-snapshot`: `WINDOW empate AS (PARTITION BY itemKey, metric, originAt)`; `conflitoVersao = min(contentHash) <> max(contentHash)` sobre as versões empatadas na maior `originAt`. Eleição, keyset e paginação não mudam (`originAt DESC, versionSeq ASC`). `contentHash` continua fora da resposta. A rota de fatos do lote (`source-batches/:id/facts`) não ganha o campo.
- **FastAPI.** `RfbLatestFactOut` (= `RfbFactOut` + `conflitoVersao: bool` obrigatório) em `RfbFactPage`. `GET /api/v1/fatos-rfb` devolve `conflitoVersao` em cada item (`FatoVigenteRfb`); `semantica` continua `ULTIMA_VERSAO_CONHECIDA`. O valor do fato em conflito continua visível (não é total nem apuração); o consumidor não pode somá-lo.

## S1 · tabelas tipadas e escrita na promoção

### Migration `202612200001_rfb_historico_tipado`

Aditiva: seis tabelas novas, nenhuma linha antiga tocada. Regras comuns: `timestamptz(6)`, dinheiro `numeric(18,2)` **sem CHECK de sinal**, opcional omitido no arquivo = `NULL` (nunca zero), chaves estrangeiras `ON DELETE RESTRICT`, gatilhos contra `UPDATE`, `DELETE` e `TRUNCATE` em todas.

| Tabela | Colunas | Restrições |
| --- | --- | --- |
| `RfbArquivo` | `batchId` (PK, FK `SourceBatch`), `environment`, `baseCnpj`, `feed`, `tiqueteSolicitacao` (128), `ni` (char 8), `niInformado` (14), `niConsumidor` (14), `geradoEm`, `schemaVersion`, `sha256`, `escritaPor` (`INGESTAO`/`REPROCESSAMENTO`/`BACKFILL`), `knownAt`, `registros` | CHECK de dígitos (`ni` 8; `niInformado` 8 ou 14 com prefixo = `ni`; `niConsumidor` 11 ou 14); `ni = baseCnpj` |
| `RfbDebitoVersao` | `id`, `batchId` (FK `RfbArquivo`), `ordinal`, `environment`, `baseCnpj`, `pa`, `itemKey` (128), `origem`, `documento`, `chave` (100), `emissao`, `registro`, `atualizacao`, `sourcePointer`, `knownAt`, `valorHash`; `apurado`, `saldoDevedor` NOT NULL; `excedente`, `inexigivel`, `suspenso`, `pgtoAntecipado`, `extinto` anuláveis | UNIQUE `(batchId, ordinal)` e `(batchId, pa, itemKey)`; `itemKey = 'of1:' ∥ origem ∥ ':' ∥ documento ∥ ':' ∥ chave`; origem e documento na união |
| `RfbCreditoVersao` | mesmo cabeçalho; `apurado`, `saldoCredor` NOT NULL; `excedente`, `inapropriavel`, `suspenso`, `prescrito`, `aApropriar`, `apropriado`, `inutilizavel`, `utilizado`, `restabelecido`, `pedidoRessarcimento` anuláveis | idem |
| `RfbDarfVersao` | `id`, `batchId`, `ordinal`, `environment`, `baseCnpj`, `feed`, `dataArrecadacao` (date), `numeroDarf` (char 17), `tipo`, `niAdquirente`, `niContribuinte`, `sourcePointer` | UNIQUE `(batchId, ordinal)`; CHECK por feed/tipo: RAD (pagamento tipo 1) exige `niAdquirente` sem `niContribuinte`; PCONT (pagamento tipo 2) exige `niContribuinte` sem `niAdquirente`; recolhimento tipo 1 sem os dois |
| `RfbDarfComposicao` | `id`, `darfId` (FK), `batchId` (FK `RfbArquivo`), `ordinal`, `environment`, `baseCnpj`, `feed`, `numeroDarf`, `tipo`, `sequencial`, `pa`, `itemKey`, `vencimentoTexto`, `vencimentoData` XOR `vencimentoEm`, `niContribuinte`, `niFornecedor`, `chaveDfe`, `principal`/`multa`/`juros`/`total` NOT NULL, `originAt` (= `geradoEm`), `knownAt`, `valorHash`, `sourcePointer` | UNIQUE `(batchId, ordinal)` e `(batchId, pa, itemKey)`; RAD usa `vencimentoEm` (date-time), PCONT e recolhimento `vencimentoData` (date); `niFornecedor` obrigatório só em recolhimento; `niContribuinte` só em RAD; `chaveDfe` nunca em PCONT |
| `RfbSchemaDrift` | `id`, `environment`, `baseCnpj`, `feed`, `etapa` (`INGESTAO`/`REPROCESSAMENTO`/`BACKFILL`), `codigo`, `caminho`, `schemaVersion`, `sha256`, `requestId` (FK `SyncRequest`), `batchId?` (FK `SourceBatch`), `ocorridoEm` | UNIQUE `(etapa, requestId, sha256, schemaVersion, codigo)` |

Índices de leitura futura: `(environment, baseCnpj, pa, itemKey, atualizacao DESC, knownAt)` em débito e crédito; `(environment, baseCnpj, feed, pa, itemKey, originAt DESC, knownAt)` na composição (o `feed` entra porque pagamento RAD e recolhimento compartilham o tipo 1). CHECKs de origem e documento com a união atual: origem `0, 20–34, 50–56`; documento `55, 57, 62–67, 83, 91–94, 97, 98`.

**Vigência futura (regra da 04E, registrada aqui).** Vence a maior `atualizacao` (documento) ou `originAt` (composição); empate = menor `knownAt` e depois menor versão do lote. `valorHash` = sha256 do JSON canônico do vetor monetário do registro, com `NULL` como `"0.00"` (só valores; nenhum NI, chave ou data). Hashes diferentes no empate = conflito.

**Rollback.** `apps/persistence/test/fixtures/rollback-0019.sql` (antes do rollback-0018): remove as seis tabelas e as funções; aborta se houver linha em qualquer uma delas (o histórico tipado nunca é apagado por script).

**Readiness.** Exige as seis tabelas (consulta com as colunas novas); base sem a migration = 503.

### POST `/internal/v1/source-batches` com `historico?`

- Campo opcional `historico`: `{tiqueteSolicitacao, ni, niInformado, niConsumidor, geradoEm, registros[]}`.
  - Documento: `{ordinal, pa, origem, documento, chave, emissao, registro, atualizacao, sourcePointer, valores}`; `valores` tem todas as chaves do feed, string com 2 casas ou `null` (obrigatórias nunca `null`).
  - DARF: `{ordinal, dataArrecadacao, numeroDarf, tipo, niAdquirente, niContribuinte, sourcePointer, composicao[]}`; composição `{ordinal, sequencial, pa, vencimento, niContribuinte, niFornecedor, chaveDfe, principal, multa, juros, total, sourcePointer}` (opcionais `null`).
- **Paridade na mesma transação**, antes de gravar: (a) lote com `historico` exige fatos oficiais e cobertura; (b) o conjunto `(itemKey, pa, métrica)` derivado do histórico é igual ao dos itens; (c) cada valor é igual; (d) valor `NULL` no histórico se e somente se o fato é `OMITIDO_ZERO`; (e) `registros` (documentos ou composições) = `recordCount`; `ni = baseCnpj`; `geradoEm` = `generatedAt`; `tiqueteSolicitacao` = tíquete da solicitação (quando gravado); ordinais únicos. Qualquer diferença = **400 `HISTORICO_DIVERGENTE`** sem gravar nada (nem lote, nem fatos, nem cobertura).
- Escrita: `RfbArquivo` (`escritaPor = INGESTAO`, `knownAt` = o mesmo relógio do banco dos fatos) e as linhas tipadas, por `INSERT … SELECT FROM jsonb_to_recordset` (instantes com microssegundos, sem passar por `Date`).
- Replay (mesmo sha256) não duplica: devolve o lote existente sem escrever histórico.
- Sem o campo: comportamento atual; o lote fica pendente de backfill (S3).
- Limite do corpo 12 → **16 MiB**; 20.000 fatos com histórico cabem na transação de 30 s (medido no teste de volume).

### Drift de ingestão

`DOWNLOAD_REJECTED` com `errorCode = ARQUIVO_SCHEMA_INCOMPATIVEL`, `rejectedSha256` e o novo campo opcional `schemaVersion` grava `RfbSchemaDrift` (`etapa = INGESTAO`, `caminho = rejectionPath`) na mesma transação da transição (`syncs.ts`), com `ON CONFLICT DO NOTHING`. Sem `schemaVersion` (worker antigo), nada de drift e a transição segue como antes.

## S2 · parser e escrita dupla

- `rfb_oficial.py`: `OfficialBatch.historico` com os registros tipados lidos do documento já validado (mesmo ordinal da ordem do arquivo; ponteiro do registro). `niInformado` = o `ni` como veio (8 ou 14 dígitos, antes da normalização). Zero informado vira `"0.00"`; opcional omitido vira `null`.
- `batches.py`: modelos `HistoricoIn` estritos; `SourceBatchIn.historico` opcional; `payload()` omite o campo quando ausente.
- `worker.py`: envia `historico` junto com os itens (escrita dupla numa só transação da persistência) e `schemaVersion` no `DOWNLOAD_REJECTED` de schema. `HISTORICO_DIVERGENTE` = recusa não retentável (`ARQUIVO_HISTORICO_DIVERGENTE`).
- `CBS_RFB_HISTORICO_TIPADO=off` desliga o envio (o corpo volta a ser idêntico ao anterior); padrão ligado. Declarado nos `compose*.yaml` dos workers.
- `niConsumidor` pode ser CPF: nunca em log, evento ou leitura pública (só na tabela `RfbArquivo`).

## S3 · backfill (implementado)

- Migration `202612200002_rfb_jobs_historico`: `Job_kind_check` ganha `RFB_BACKFILL` e `RFB_REPROCESS` (aditiva; readiness exige o CHECK). `rollback-0020.sql` roda antes do `rollback-0019.sql` e aborta se houver job desses tipos. Só as rotas `/internal/v1/rfb-history` criam esses jobs; `POST /internal/v1/jobs` recusa (400 `INVALID`).
- Schemas anteriores de débito e crédito vendorizados em `contracts/schemas/rfb/oficial/historico/` (`git show 045ea52:…`, sha256 `b7e342c316e7c879…` e `e5520bbdb1ea587d…`, manifesto próprio, hashes fixados em `rfb_oficial.HISTORICAL_SCHEMAS`). `OfficialCatalog.load_history` + `parse_version(schemaVersion, …)`; versão desconhecida ou de outro feed = `SCHEMA_DESCONHECIDO`. O catálogo do download continua só com os vigentes.
- `POST /api/v1/historico-rfb/backfill {environment, baseCnpj}` (ADMIN, mesma origem): um job por lote oficial (`schemaVersion` rfb-*) sem `RfbArquivo`, chave `backfill:{batchId}:{falhas anteriores + 1}` (até 200 por chamada; `restantes`). 202 se criou; 200 se todos já existiam. `GET /api/v1/historico-rfb/status`: pendentes (total e até 100 IDs), concluídos por `escritaPor`, jobs por estado, drift por etapa e código e paridade EAV × tipado (quantidade e soma por lote e métrica; só contagens e IDs).
- Worker (`worker` em demo, `rfb-worker` em homologacao/producao; os dois reclamam os dois tipos, cada um no seu ambiente): o job é tratado antes de `_resolve` (sem configuração, token ou HTTP). Contexto com lease → `RawStore.read(rawRef)` (hash do nome) → sha256 = lote → `parse_version` com o tíquete e a raiz originais → `POST /internal/v1/rfb-history/backfill {lease, batchId, historico}`.
- Persistência: sob o lock do escopo do lote, confere job/lote, paridade contra os `RfbFactVersion` daquele lote (mesma `historicoOf` da S1) e grava com `knownAt = SourceBatch.capturedAt` (expressão SQL, sem `Date`) e `escritaPor = BACKFILL`, concluindo o job na mesma transação. `RfbArquivo` já existente = só conclui. Falhas terminais com drift `BACKFILL` e job FAILED: `BRUTO_AUSENTE`, `HASH_DIVERGENTE`, `SCHEMA_DESCONHECIDO`, `PARIDADE_DIVERGENTE` (e `TIQUETE_AUSENTE` ou o código do parser, se houver).

## S4 · reprocessamento da quarentena (implementado)

- `POST /api/v1/historico-rfb/reprocessamentos {environment, baseCnpj, jobId}` (ADMIN): elegível se o SYNC_FEED terminou FAILED com `ARQUIVO_SCHEMA_INCOMPATIVEL`, `rejectedSha256` e sem lote. Chave `reproc:{requestId}:{schemaVersion vigente do feed}`: repetir no mesmo schema = mesmo job (inclusive depois de concluído), schema novo = nova tentativa. 202/200/404/409 `NAO_ELEGIVEL`.
- Worker: deriva a ref (ambiente, raiz, feed, `rejectedSha256`), lê o bruto, valida pelo schema vigente e promove por `POST /internal/v1/source-batches` com o lease do job, itens, histórico (respeita `CBS_RFB_HISTORICO_TIPADO`) e `ingestion_declaration(current)` (sempre INDETERMINADA). `batches.ts` aceita o lease de `RFB_REPROCESS` quando `payload.requestId` = `requestId` e `rejectedSha256` = `sha256`; declaração COMPLETA = 400. Não limpa o erro da solicitação nem altera o job original; `escritaPor = REPROCESSAMENTO`, `knownAt` = promoção, `originAt` do arquivo. Ainda incompatível = drift `REPROCESSAMENTO` e job SUCCEEDED com `{codigo, rejectionPath, schemaVersion}`.
- `coverage.ts`: lacunas filtradas por `batch IS NULL OR batch.capturedAt > corte`.
- Auditoria: `CONSULTA_INGERIDA` com o código `REPROCESSADA` e `CONSULTA_ESTADO` com `REPROCESSAMENTO_INCOMPATIVEL`, do job de reprocessamento (sem mudar CHECK). O monitoramento ignora eventos de jobs `RFB_BACKFILL`/`RFB_REPROCESS`; a trilha da 06G (`rfb-audit`) só lê jobs `SYNC_FEED`, então nenhum dos dois conta como consulta nova. `GET /internal/v1/syncs` traz `reprocessedBatchId` para o job FAILED com lote, e `GET /api/v1/sincronizacoes` mostra a solicitação como `PROMOVIDA` com esse lote.

## S5 · leitura tipada, pendências e encerramento (implementado)

- `GET /internal/v1/rfb-history/current?environment&baseCnpj&feed&pa[&corteConhecimento][&after][&limit]`: registros de documento vigentes no corte pela regra acima (maior `atualizacao`; empate = menor `knownAt`, depois menor versão do lote; `valorHash` divergente no empate = `conflitoVersao`), com `escritaPor`, lote e vetor de valores. Equivalente ao `rfb-snapshot` (mesma seleção por métrica). Nenhum relatório a usa (troca na 04E).
- Pendências e paridade em `GET /internal/v1/rfb-history/status` (S3). [ADR 019](../decisions/019-historico-tipado-rfb.md) e operação em [OPERACAO-RECEITA.md](../OPERACAO-RECEITA.md).

## Critérios de aceite

- [x] S0 · empate de `originAt` com conteúdo divergente sinaliza `conflitoVersao` em `rfb-facts` e em `GET /api/v1/fatos-rfb`; sem empate ou empate igual = `false`; corte de eleição inalterado. *Evidência: `snapshot.db.test.mjs` "02F · empate de originAt" (vermelho antes: campo ausente); `test_leitura_rfb_api.py::test_latest_facts_semantics`, `test_leitura_rfb_contract.py::test_02h_latest_facts_require_conflict_flag` (vermelhos antes: ImportError).*
- [x] S1 · lote com `historico` grava `RfbArquivo` e as linhas tipadas dos quatro feeds na transação da promoção, com opcional omitido `NULL`, zero informado `0.00`, instantes com microssegundos e `knownAt` igual ao dos fatos. *Evidência: `oficial.db.test.mjs` "02H-S1 · histórico tipado" (débito, crédito, RAD/PCONT/recolhimento, arquivo vazio); 18 de 20 vermelhos com o `batches.ts` do HEAD.*
- [x] S1 · divergência de paridade (conjunto, valor, nulo × `OMITIDO_ZERO`, contagem, raiz, geradoEm, tíquete) = 400 `HISTORICO_DIVERGENTE` sem resíduo em nenhuma tabela. *Evidência: `oficial.db.test.mjs` "paridade: …" (10 casos + contagem e sint-2) e forma por feed = 400 `INVALID`.*
- [x] S1 · replay do mesmo lote não duplica histórico; `UPDATE`, `DELETE` e `TRUNCATE` recusados nas seis tabelas; CHECKs por feed/tipo e de dígitos recusam linha incoerente. *Evidência: `oficial.db.test.mjs` "replay…" e "UPDATE, DELETE e TRUNCATE recusados…".*
- [x] S1 · drift de ingestão gravado uma vez por `(etapa, requestId, sha256, schemaVersion, codigo)` na transação do `DOWNLOAD_REJECTED`. *Evidência: `download.db.test.mjs` "02H · recusa de schema com schemaVersion…" (vermelho com o `syncs.ts` do HEAD).*
- [x] S1 · migration aditiva: base na 0018 preserva evidência byte a byte, readiness 503→200, sem drift do schema Prisma, rollback-0019 (aborta com histórico) e reaplicação. *Evidência: `migration.db.test.mjs` "migration 202612200001…" (2 testes, vermelhos sem a migration) e rollback-0019 em todas as cadeias.*
- [x] S1 · 20.000 fatos com histórico em uma transação dentro de 30 s; corpo até 16 MiB. *Evidência: `oficial.db.test.mjs` "volume…" (19.999 fatos de débito com chave de 100: corpo 12,76 MiB em 6,8 s; acima de 16 MiB = 413); `validation.test.mjs` limite de 16 MiB.*
- [x] S2 · toda propriedade dos quatro schemas vigentes tem destino no histórico (o teste falha se a Receita acrescentar campo); RAD e PCONT; NI com zero à esquerda; `ni` de 14 dígitos guardado em `niInformado`; flag `off` reproduz o corpo atual; `niConsumidor` fora de log. *Evidência: `test_historico_tipado.py` (15 testes; coleta falha com o código do HEAD).*
- [x] S3 · backfill de lote antigo com código retirado valida pelo schema da sua versão e grava `BACKFILL` com paridade. *Evidência: `historico.db.test.mjs` "02H-S3" (4 testes: documento 64 com `rfb-1.0.0.b7e342c316e7`, `knownAt = capturedAt`, segunda execução e replay sem gravar, segundo job só conclui, paridade divergente e bruto ausente = drift `BACKFILL` terminal, nova rodada `:2`, POST genérico 400, paridade zero em banco misto INGESTAO + BACKFILL + sint-2); `test_historico_jobs.py` (código retirado lido só pelo schema do lote, schema desconhecido, hash fixado, bruto ausente/adulterado/sha do lote/sem tíquete = drift, zero chamada à Receita e ao resolvedor real, OPERADOR 403, origem cruzada 403); `migration.db.test.mjs` 0020 (readiness 503→200, sem drift, rollback-0020 aborta com job e reaplica). Vermelhos antes: 11/11 em `historico.db` e coleta de `test_historico_jobs.py`.*
- [x] S4 · lote em quarentena por código 5.1 reprocessado sem chamada à Receita; lacuna continua visível em corte anterior ao reprocessamento. *Evidência: `historico.db.test.mjs` "02H-S4" (promove uma vez com o lease, `REPROCESSAMENTO`, solicitação e job original intactos, replay 200, mesmo schema = mesmo job, outro schema depois do lote = 409; ainda incompatível = drift e result sem lote, schema novo = nova tentativa; arquivo antigo não vence no snapshot; cobertura INDETERMINADA e COMPLETA recusada; lacuna no corte anterior e não no atual; evento do reprocessamento fora do monitoramento); lacuna e monitoramento vermelhos com o `coverage.ts`/`rfbMonitoring.ts` do HEAD. `test_historico_jobs.py`: promoção com o lease do job, espiões da Receita e do resolvedor real sem chamada, ainda incompatível sem lote.*
- [x] S5 · pendências e paridade consultáveis; ADR e operação documentadas. *Evidência: `historico.db.test.mjs` "02H-S5" (corte passado reproduz o estado, arquivo atrasado não vence, empate divergente = conflito com vencedor de menor `knownAt`, equivalência por métrica com o `rfb-snapshot` em três cortes, escopo isolado, corte futuro 409, lote sem histórico fora); status do S3; [ADR 019](../decisions/019-historico-tipado-rfb.md); [OPERACAO-RECEITA.md](../OPERACAO-RECEITA.md).*
- [x] Smoke Docker (`smoke_rfb`) em projeto Compose isolado com a escrita dupla ligada. *Evidência: `smoke_rfb` aprovado em `cbs-smoke-02h` (porta 18093, recriado do zero e derrubado com `down -v`); 4 lotes, 4 `RfbArquivo` `INGESTAO` (2/1/2/1 registros), nenhum lote sem histórico.*

## Decisões de implementação (S0–S2)

- `DOWNLOAD_REJECTED` ganhou `schemaVersion` opcional (só com `ARQUIVO_SCHEMA_INCOMPATIVEL`; com outro código = 400 sem transição): a persistência não conhece o hash do schema e o drift precisa dele.
- Forma por feed incoerente (chave de valor de outro feed, obrigatório nulo, NI fora da regra RAD/PCONT/recolhimento, data inválida) = 400 `INVALID`; `HISTORICO_DIVERGENTE` fica só para a paridade com os itens.
- O cliente Python mapeia o 400 `HISTORICO_DIVERGENTE` para `Rejected`; o worker grava `DOWNLOAD_REJECTED` `ARQUIVO_HISTORICO_DIVERGENTE` (não retentável, nada gravado).
- Gatilho extra `RfbArquivo_coerente`: o arquivo repete escopo, feed, sha256 e `schemaVersion` do lote ou a inserção falha. As linhas tipadas exigem raiz numérica (`baseCnpj ~ '^[0-9]{8}$'`).
- A coerência `numeroDarf`/`tipo`/`feed` da composição com o seu DARF é garantida pelo código (mesma inserção), não por FK composta.
- `id` das tabelas novas sem default no banco (o schema Prisma gera no cliente); toda inserção SQL usa `gen_random_uuid()`.

## Decisões de implementação (S3–S5)

- Rotas internas sob `/internal/v1/rfb-history`: `backfill-jobs`, `reprocess-jobs`, `jobs/:id/context`, `jobs/:id/drift`, `backfill`, `status` e `current`. O tíquete só vai ao worker no contexto (com lease), nunca a log ou leitura pública.
- `rawstore.py` distingue `RawMissing` de `RawHashMismatch` (subclasses de `RawStoreError`); o worker confere ainda o sha256 do lote.
- O reprocessamento pede o schema vigente de cada feed na API (`schemaVersions`); a persistência escolhe o do feed da solicitação. Worker com outro schema vigente = `SCHEMA_VERSAO_DIVERGENTE` retentável, nada gravado.
- Lote reprocessado com `CBS_RFB_HISTORICO_TIPADO=off` entra sem histórico e fica pendente de backfill (observado no smoke).
- `TIQUETE_AUSENTE`: solicitação sem tíquete gravado não é relida (o parser exige o tíquete original).
- Monitoramento: o filtro exclui eventos de jobs `RFB_BACKFILL`/`RFB_REPROCESS` (evento de job inexistente continua contando, como antes).

## Painel web do histórico (U1, posterior à S5)

- Em `/receita` (só ADMIN, capacidade `rfbHistory.manage`; o servidor continua recusando com 403), abaixo das consultas da empresa: painel "Histórico dos arquivos da Receita" por ambiente (Demonstração, QAS ou PRD; começa no ativo) e matriz da empresa selecionada. Mostra só contagens e IDs do `GET /status` (sem histórico, com histórico por forma de escrita, tarefas de recarga, conferência com a importação, pendências por etapa e código) e a ação "Recarregar histórico" (`POST /backfill`, confirmação digitada da raiz, desabilitada com motivo em texto enquanto envia, sem pendência ou com recarga na fila/rodando; relê a situação a cada 15 s durante a recarga). O texto diz que a Receita não é contatada e que arquivo ausente ou adulterado fica em Pendências. Lib `apps/web/src/lib/historico-rfb.ts` com `z.strictObject` igual a `HistoryStatus`/`BackfillOut`.
- **Lacuna (reprocessamento).** O `GET /status` não lista as consultas elegíveis ao `POST /reprocessamentos` (só o total de desvios por etapa e código, sem `jobId`). O painel não oferece "Reprocessar" e mostra o aviso de capacidade pendente. Para ter o botão: expor no status, só para ADMIN, a lista curta (até 100) de `jobId` das solicitações SYNC_FEED FAILED com `ARQUIVO_SCHEMA_INCOMPATIVEL`, `rejectedSha256` e sem lote, com feed e data (sem tíquete, NI ou sha), em fatia própria com teste de contrato.

## Passagem para a próxima etapa

A 04E troca a leitura dos relatórios para as tabelas tipadas (`GET /internal/v1/rfb-history/current` já aplica a regra e é equivalente ao snapshot) e decide a aposentadoria do EAV. Antes, rodar o backfill no `cbs-local` (migrations 0018–0020) e conferir paridade zero no status.
