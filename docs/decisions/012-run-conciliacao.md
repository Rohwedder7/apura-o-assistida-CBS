# ADR 012 · Run persistido do motor de débitos e rotas de conciliação (SPEC 04A-2a)

Status: proposta da fatia 04A-2a, aguarda revisão. Nenhuma aprovação fiscal decorre desta decisão. Complementa o [ADR 011](011-motor-debitos.md) (motor), o [ADR 005](005-jobs-lease.md) (locks) e o [ADR 010](010-promocao-sap.md) (padrão de transação e gatilhos).

## Decisão

- **D1 · Fronteira e entrada.** A FastAPI é dona da regra. Ela valida a evidência (Pydantic `extra="forbid"`, mesma forma do `Entrada` do motor), executa `motor_debitos.executar` e calcula `inputSha256` e `runKey`. O serviço TypeScript confere a estrutura e a coerência mecânica e grava o run. Essa coerência cobre `findingCount` igual ao número de resultados, ordinais contíguos 1..n, `contagens.grupos = n`, soma de `porStatus = n`, PA de cada resultado igual ao do run, delta só com os dois lados e no máximo um grupo por item. O TypeScript não recalcula status, delta, ponte nem hash. A evidência vem no corpo do POST. Nenhum adaptador lê `SapFact`/`RfbFactVersion` e nenhuma migration toca essas tabelas; isso fica para a 04A-2b. Os códigos de natureza, modelo e origem são opacos e declarados pelo chamador sintético (premissa P-1).
- **D3 · Idempotência por conteúdo.** Não há `Idempotency-Key`:
  - `inputSha256` = SHA-256 do JSON canônico de `{manifesto de saída, rfb, sap, cobertura}`, com itens ordenados por (identidade, itemId, valor) e grupos de cobertura ordenados por identidade. O corte entra normalizado em UTC `Z`;
  - `runKey` = SHA-256 de `{manifesto de saída, inputSha256}`;
  - mesmo runKey com o mesmo `resultHash` = `200` e `created: false`; runKey novo = `201`; mesmo runKey com outro `resultHash` = `409 RUN_CONFLICT`.

  A exclusão mútua vem de `pg_advisory_xact_lock(727007, hashtext(env|baseCnpj|runKey))`, com 727007 confirmado livre, e de UNIQUE `(environment, baseCnpj, runKeySha256)`.
- **D4 · Sinal e estorno fora da fatia** (AT-21 pendente). O motor compara valores negativos como vieram e o banco os grava sem CHECK de sinal. Testes: `test_negative_values_are_compared_as_received_and_persisted` e o caso equivalente em `reconciliation.db.test.mjs`.
- **D5 · Só demonstração.** O POST exige `evidenciaTipo = "SINTETICA_SOFTWARE"` e um escopo `demo`; outro ambiente recebe `422 AMBIENTE_NAO_SUPORTADO`. O run guarda `evidenceKind = SINTETICA_SOFTWARE` e `coverageOrigin = INJETADA`, com CHECK no banco, inclusive `environment = 'demo'`. Toda resposta traz `aprovacaoFiscal = "NAO_APROVADA"` e `evidencia {tipo, coberturaOrigem, rfb, sap}`.
- **D6 · Paginação.** O TypeScript pagina por `afterOrdinal` (keyset sobre UNIQUE `(runId, ordinal)`, sem OFFSET; parâmetro de query desconhecido = 400). A FastAPI emite um cursor opaco: base64url sem padding do JSON canônico `{v:1, r:runId, o:ordinal, h:resultHash[:16]}`. O decodificador só aceita o texto exato que ele mesmo emitiria. Cursor adulterado, não canônico, de outro run, de outro hash ou com ordinal fora de `1..findingCount-1` recebe `400 CURSOR_INVALID`.

### Contrato público

- `POST /api/v1/conciliacoes`: sessão e mesma origem. O corpo é `{evidenciaTipo, manifesto, rfb, sap, cobertura}`, com até 5000 itens e 5000 grupos de cobertura por lado. A resposta (`201`/`200`) traz `{runId, created, aprovacaoFiscal, evidencia, manifesto, hashResultado, chaveExecucao, entradaSha256, contagens, ponte, totalGrupos, criadoEm}`. Erros: `422 INVALID` (campo extra, float, CNPJ ou chave numéricos, PA fora do escopo, itemId em duas identidades, corte sem fuso, mais de duas casas), `422 AMBIENTE_NAO_SUPORTADO`, `409 RUN_CONFLICT`, `503 SERVICE_UNAVAILABLE` sem detalhe.
- `GET /api/v1/conciliacoes/{id}/resultados?environment&baseCnpj&limit=100 (1..500)&cursor`: devolve o mesmo resumo, `itens[{id, ordinal, identidade, status, motivo, ladoObservado, rfb, sap, delta, efeitoPonte, composicao}]` e `proximoCursor`. Erros: `404 CONCILIACAO_NAO_ENCONTRADA` (inclusive para outro escopo), `400 CURSOR_INVALID` e `422` para limite fora da faixa. Dinheiro sai como string com duas casas e ausência como `null`; CNPJ e chave saem como texto.
- `GET /api/v1/resultados/{id}?environment&baseCnpj` (04A-2b parcial): `id` é o UUID público do resultado, aditivo em cada item de `itens`. Devolve `{id, runId, aprovacaoFiscal, evidencia, hashResultado, criadoEm, ordinal, identidade, status, motivo, ladoObservado, rfb, sap, delta, efeitoPonte, linhasRfb, linhasSap, rastreabilidade}`; `linhasRfb`/`linhasSap` são as partes `{itemId, valor}` da composição e `rastreabilidade = "ITEM_ID_INJETADO"` (não há ponteiro JSON nem linha SAP persistida). Sem hashes de manifesto, entrada ou runKey. Erros: `404 RESULTADO_NAO_ENCONTRADO` (id inexistente e outro escopo, idênticos), `422 AMBIENTE_NAO_SUPORTADO`, `422 INVALID`, `401`, `503`. Rota interna só leitura: `GET /internal/v1/reconciliation-findings/:id` (uma query por PK com JOIN no run).
- **Desvio declarado do contrato §5:** a referência propõe `202 + runId` (cálculo enfileirado). Nesta fatia o cálculo é síncrono e limitado a 5000 itens por lado, por isso a resposta é `201`/`200` com o run publicado. Um job `RECONCILIATION` fica para quando houver adaptador sobre fatos persistidos.

### Dados (migration `202612050005_conciliacao_run`, aditiva)

- `ReconciliationRun` guarda escopo, PA, corte (`timestamptz`, lido em texto UTC com microssegundos), layout, `regraVersao`, `tolerancia NUMERIC(18,2)`, agregação, os quatro hashes (CHECK hex), evidência e origem da cobertura, itens por lado, `contagens` e `ponte` em `jsonb` e `findingCount`. CHECKs: `contagens.grupos = findingCount` e `findingCount <= itens dos dois lados`.
- `ReconciliationFinding` guarda ordinal, identidade em texto, status (enum por CHECK), motivo, lado observado, `rfb`, `sap`, `delta` e `efeitoPonte` em `NUMERIC(24,2)` anulável, sem CHECK de sinal, e a composição em `jsonb`. **Desvio do plano:** o plano previa `NUMERIC(18,2)`, mas a soma N:1 e o delta podem passar da escala de origem (contratos §4: "totais precisam de precisão suficiente"). CHECK: delta nulo ou `delta = sap − rfb` com os dois lados presentes.
- As duas tabelas são append-only: gatilhos recusam UPDATE, DELETE e TRUNCATE. Um gatilho deferido confere no commit que o run tem exatamente `findingCount` resultados. Um gatilho por instrução confere, após cada inclusão, o PA, a numeração e a contagem exata, de modo que inclusão parcial ou posterior é recusada. A rota grava os resultados numa única instrução (`jsonb_to_recordset`).
- Rotas internas: `POST /internal/v1/reconciliation-runs` (corpo até 16 MiB; o pior caso de 5000 + 5000 itens tem cerca de 6,4 MB, conferido em teste), `GET /internal/v1/reconciliation-runs/:id` e `GET .../:id/findings?afterOrdinal&limit`. A readiness passa a exigir as tabelas novas.

## Premissas declaradas

- P-1: natureza, modelo e origem são opacos e declarados pelo chamador sintético. Não há tabela de domínio nem equivalência com o leiaute da Receita.
- A entrada bruta não é gravada; ficam `inputSha256` e a composição `{itemId, valor}` de cada grupo. Todo item aparece na composição de algum grupo. Os grupos de cobertura injetados aparecem só no hash.
- Herdadas do ADR 011, todas sem aprovação do Fiscal: N:1 injetada, métrica comparável única, tolerância padrão zero, sinal do unilateral só para a ponte e cobertura injetada.

## Recuperação

- A migration é aditiva e não altera dados existentes. Se falhar, use `prisma migrate resolve --rolled-back 202612050005_conciliacao_run` antes de reaplicar.
- O rollback manual está testado em `apps/persistence/test/fixtures/rollback-0009.sql`. Ele remove os gatilhos, as funções `cbs_recon_*`, as duas tabelas (**apaga os runs**) e o registro da migration. Reenviar a mesma entrada recria o run com o mesmo `runKey` e o mesmo hash. As cadeias de rollback das migrations anteriores passam a começar pelo `rollback-0009.sql`.

## Limitações e pendências

- AT-09, AT-10 e AT-21 continuam pendentes, e o status de AT-14 não muda. Faltam o ponteiro da linha SAP (o detalhe expõe só o `itemId` injetado), a pista "verificar competência", o adaptador sobre `SapFact`/`RfbFactVersion`, a cobertura real (`cbs/coverage.py`), a regra de sinal/estorno, outros ambientes e a UI.
- Pelo nginx, só a location exata `= /api/v1/conciliacoes` aceita corpo até 10 MiB (`proxy_read_timeout`/`proxy_send_timeout` 45s, sem buffer em disco); `/api/` segue com 1 MiB. O pior caso público medido (5000 itens e 5000 grupos de cobertura por lado, campos no máximo) tem cerca de 7,0 MiB em JSON compacto e 9,0 MiB indentado (`test_proxy_v1.py`). Acima de 10 MiB a resposta é 413 do nginx.
- Autorização por empresa é da 06A: qualquer sessão lê qualquer run `demo` com o escopo certo.
