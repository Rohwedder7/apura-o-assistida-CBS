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

## Adendo 04A-2b.1 · run a partir dos dados gravados (2026-12-27)

Status: implementado com premissas provisórias. Nenhuma aprovação fiscal decorre deste adendo: todo run segue com `aprovacaoFiscal = "NAO_APROVADA"`.

### Contrato

- `POST /api/v1/conciliacoes/dados-gravados` recebe `{environment: "demo", baseCnpj, pa, corte}`. O corte é obrigatório, com fuso e não futuro, e desce ao milissegundo. A resposta é a mesma do POST sintético (`201`, ou `200` na repetição), com `evidencia.tipo = DADOS_GRAVADOS` e `coberturaOrigem = DERIVADA`. Exige vínculo de escrita na raiz (06A).
- A FastAPI lê a evidência de cobertura, os fatos vigentes no corte e a cadeia de lotes SAP, decide as recusas, monta a `Entrada` e executa o motor sem alterá-lo. O TypeScript aplica o corte na leitura (`GET /internal/v1/rfb-facts?cutoff`), grava o run e resolve o ponteiro.
- O servidor gera o `itemId`: `sap:{importId}:{ordinal}` e `rfb:{factVersionId}`. O detalhe `GET /api/v1/resultados/{id}` desse run traz `rastreabilidade = PONTEIRO_PERSISTIDO`; `linhasSap[]` ganha `importId`, `ordinal`, `sheet` e `line`, e `linhasRfb[]` ganha `batchId`, `ordinal` e `sourcePointer`.
- O ponteiro é resolvido na leitura e só no ambiente, na raiz, no PA, na métrica e na chave do resultado. O que não resolve volta com os campos de origem nulos; a composição gravada continua visível.
- Quando a evidência é gravada, o `runKey` inclui `evidencia: "DADOS_GRAVADOS"`. Assim, um POST sintético com a mesma entrada não toma o lugar do run. As chaves e os hashes sintéticos não mudaram.

### Recusas

Todas respondem `422` sem gravar; nada é truncado nem descartado: `CORTE_NO_FUTURO`, `AMBIENTE_NAO_SUPORTADO`, `SEM_DADOS` (inclui raiz sem solicitação à Receita), `EVIDENCIA_TRUNCADA`, `LAYOUTS_SAP_MULTIPLOS`, `CONFLITO_VERSAO`, `ACIMA_DO_LIMITE` (mais de 5000 itens em um lado) e `CHAVE_NAO_COMPARAVEL` (com `quantidade`; desde a 04A-2b.5, só para registro sem chave). Leitura que não bate com a evidência responde `503`, também sem gravar.

A evidência traz no máximo 2000 versões da Receita por consulta. Por isso, do lado da Receita, o limite prático é `EVIDENCIA_TRUNCADA` acima de 2000 versões, antes dos 5000 itens.

### Premissas provisórias (NAO_APROVADA)

- Só `DEBITO_APURADO` dos dois lados. As demais métricas ficam fora da comparação.
- Modelo SAP = posições 21 e 22 da chave; modelo da Receita = `documento`; origem SAP = `"0"`.
- **Divergência do ADR 014 D4:** aqui, a origem da Receita diferente de 0 forma um grupo próprio e fica `COBERTURA_PENDENTE`; no relatório por documento ela é `NAO_COMPARAVEL`. A unificação depende de decisão do Fiscal.
- N:1 desligada (duas linhas SAP na mesma identidade = `AMBIGUO`, sem soma), tolerância `0.00`, e lado comprovado só com situação `COMPLETA`. O SAP nunca chega a `COMPLETA`; então, lado único não vira `SO_RECEITA` nem `SO_SAP` nesta fatia.
- Sem lote SAP no corte, o manifesto registra o layout `SEM_LOTE_SAP`.

### Dados e recuperação

- A migration `202612270001_conciliacao_dados_gravados` é aditiva: amplia os CHECKs de evidência e de cobertura e cria `ReconciliationRun_evidence_pair_check`, que só admite os pares (`SINTETICA_SOFTWARE`, `INJETADA`) e (`DADOS_GRAVADOS`, `DERIVADA`). Nenhuma linha muda. A readiness da persistência passa a exigir o CHECK novo.
- Rollback manual testado em `apps/persistence/test/fixtures/rollback-0024.sql`, antes do `rollback-0023.sql`. Ele aborta se houver run `DADOS_GRAVADOS`, porque o run é append-only e a versão anterior não sabe lê-lo.

### Lista das execuções (04A-2b.4)

- `GET /api/v1/conciliacoes?environment&baseCnpj&pa&limit&cursor`: os três primeiros são obrigatórios; `limit` de 1 a 50, padrão 10. Traz os dois tipos de run, do mais recente para o mais antigo por `(createdAt, id)`.
- Resposta: `{aprovacaoFiscal: "NAO_APROVADA", itens: [{runId, evidenciaTipo, corte, criadoEm, totalGrupos, contagens}], proximoCursor}`, sem hashes, tolerância nem ponte. Escopo sem execuções = `200` com lista vazia. Não há total.
- O cursor é o base64url de `{v, e, b, p, a}` (versão, ambiente, raiz, PA e último run) e só vale nesse escopo. Adulterado, de outro escopo ou de run inexistente = `400 CURSOR_INVALID`. Parâmetro inválido = `422`; raiz real sem vínculo = `404`.
- Na persistência, `GET /internal/v1/reconciliation-runs` usa keyset, sem `OFFSET`, e relê o cursor no escopo. Sem essa rota (versão anterior), a API responde `503`. Deploy: persistência, API e web; rollback na ordem inversa.
- Sem migration nem índice novo. Medido em 2026-12-28, em PostgreSQL 17 local com 2000 runs no mesmo PA: cerca de 2 ms por página no banco. Se o volume crescer, o candidato é um índice em `(environment, baseCnpj, pa, createdAt DESC, id DESC)`.

### Chave oficial fora de 44 dígitos (04A-2b.5)

Decisões do usuário, que é o Fiscal, em 2026-12-28. O run segue `NAO_APROVADA`.

- **D1.** O documento da Receita com chave de 1 a 100 caracteres fora de 44 dígitos vira grupo `NAO_COMPARAVEL`, motivo `CHAVE_FORA_DO_FORMATO_44`. Fica fora dos totais da comparação e aparece na linha, em `contagens.porStatus` e em `ponte.naoElegiveis`.
- **D2.** Essa situação prevalece sobre `AMBIGUO` e sobre a origem diferente de 0. Com mais de um item no lado, o valor do lado é nulo e a composição lista todos.
- **D3.** A chave é usada como veio, sem normalizar nem cortar espaços.
- **D4.** Registro sem chave (nula) continua recusando o run inteiro com `422 CHAVE_NAO_COMPARAVEL`; `quantidade` conta só esses registros. É a única causa desse código a partir desta fatia.
- **D5.** `regraVersao` continua `debito-apurado-gravado-v1`, com sentido ampliado: antes, a v1 recusava esses períodos. Nenhum run já gravado muda, porque nenhum tinha chave fora de 44, e o hash de entradas só com 44 dígitos está fixado em teste.
- **D6.** A tela mostra o motivo e a premissa, mas não a ponte nem a soma dos valores fora da comparação.
- **D7.** O rollback aborta se houver resultado com chave fora de 44 dígitos.

O POST sintético segue exigindo 44 dígitos em `rfb`, `sap` e nos grupos de cobertura (`422 INVALID`). Na persistência, `coherentRun` aceita chave fora de 44 só em `DADOS_GRAVADOS` com `NAO_COMPARAVEL`; o CHECK do banco repete a situação, mas não vê o tipo do run.

- **Migration `202612280001_conciliacao_chave_oficial`.** Amplia `ReconciliationFinding.chave` para 100 caracteres, tira o formato da chave de `ReconciliationFinding_identity_check` e cria `ReconciliationFinding_key_format_check`. Nenhuma linha muda. O `ALTER` trava a tabela enquanto confere os CHECKs: 0,26 s com 50 mil resultados, em PostgreSQL 17 local (2026-12-28). A readiness passa a exigir o CHECK novo.
- **Rollback.** `apps/persistence/test/fixtures/rollback-0025.sql`, antes do `rollback-0024.sql`. Se abortar, não há volta sem perder o run: corrija para frente.
- **Deploy:** persistência (com a migration), API e web; a volta é na ordem inversa. Versões misturadas: a API nova com a persistência antiga responde `503` para o período com chave fora de 44, sem gravar; a API antiga com a persistência nova recusa o período como antes, mas não lê um run que já tenha essa chave; a web antiga mostra "Motivo não reconhecido".

### Pendências

- A tela `/execucoes` abre o run de dados gravados pelo endereço, com a origem de cada linha (04A-2b.2, 2026-12-28), e o cria com raiz, PA e corte (04A-2b.3, 2026-12-28). Com o corte em branco, a tela lê o relógio do servidor em `GET /api/v1/cobertura` antes de enviar, e repetir usa o mesmo corte. Lista os runs da raiz e do PA escolhidos e reabre qualquer um sem recalcular (04A-2b.4, 2026-12-28).
- A rota passa pela location `/api/` do nginx, com `proxy_read_timeout` de 15 s; a de `/api/v1/conciliacoes` tem 45 s. Medido em 2026-12-28, em Compose local: 5000 itens SAP e 4 da Receita em 1,60 s; 5001 itens SAP = `422 ACIMA_DO_LIMITE`. O pior caso com 2000 versões da Receita não foi medido.
- Sinal e estorno (D4), outras métricas, outros ambientes e as premissas acima dependem do Fiscal.
