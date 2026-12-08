# ADR 008 · Fatos RFB versionados e declaração de cobertura

Status: proposta da SPEC 02C, aguardando revisão do solicitante. Nenhuma aprovação fiscal decorre desta decisão. Complementa o [ADR 002](002-cobertura.md) e o [ADR 007](007-download-rfb.md).

## Decisão

- Schema local `sint-2` substitui o `sint-1` nos quatro feeds. Cada registro traz `pa` (`YYYY-MM`), `metrica` (enum sintético por feed, `METRICS` em `apps/api/cbs/rfb_feeds.py`: 3 de débito, 5 de crédito e 4 por pagamentos/recolhimentos — principal, multa, juros e total; métrica de outro feed é recusada também por CHECK) e `atualizadoEm` opcional com fuso. Sem `atualizadoEm`, a origem do fato é o `geradoEm` do arquivo (`originSource=GERADO_EM`). `atualizadoEm` posterior ao `geradoEm` e fato repetido no arquivo isolam o lote em quarentena. Arquivo `sint-1` é recusado, nunca reinterpretado. Os schemas oficiais e o hash continuam PENDENTES no manifesto.
- Fato = (ambiente, raiz, feed, chave, PA, métrica). `RfbFactVersion` é append-only (gatilhos recusam UPDATE, DELETE e TRUNCATE). Cada promoção grava uma versão por item com `versionSeq = max + 1` sob o lock 727002, além de `contentHash = sha256(JSON canônico de chave, feed, PA, métrica e valor)`. Fato repetido no mesmo lote é `409 DUPLICATE_FACT_KEY`, antes da transação.
- `knownAt` vem de `clock_timestamp()` do banco, truncado em ms, e nunca do cliente. Em lote com fatos, `capturedAt = knownAt`. Um relógio anterior ao último `knownAt`/`validFrom`/`validTo`/`capturedAt` do escopo é `409 CLOCK_REGRESSION`. Um `originAt` mais de 300 s à frente do banco é `409 ORIGIN_IN_FUTURE`. O worker trata CLOCK_REGRESSION como falha retentável e ORIGIN_IN_FUTURE/DUPLICATE_FACT_KEY como `DOWNLOAD_REJECTED`.
- Visão no corte: entre as versões com `knownAt <= corte`, a vencedora tem o maior `originAt`. Em empate de `originAt`, conteúdo divergente gera `CONFLITO_VERSAO` sem vencedor, e o mesmo `contentHash` não é conflito (fica a menor versão). Um arquivo antigo que chega tarde vira versão nova, mas nunca vence. Um arquivo vazio não grava fatos e, portanto, não apaga nada.
- `FeedCoverage` é append-only: o único UPDATE admitido fecha `validTo` de NULL para um valor. Há uma declaração aberta por escopo (índice único parcial) e no máximo uma por lote. `COMPLETA` exige `baselineRef` e `reviewer` por CHECK. A FastAPI calcula a declaração e a envia com `basedOnSeq`. Se a aberta divergir, a resposta é `409 COVERAGE_STALE`, e o worker relê e tenta até 3 vezes antes de falhar o job como retentável. Lote, fatos, declaração e conclusão do job ocorrem na mesma transação sob o lease. Um replay do mesmo SHA não grava fatos nem declaração, e um lease perdido não grava nada.
- Política conservadora: a ingestão nunca declara `COMPLETA`. Sem baseline revisado a declaração é `INDETERMINADA/SEM_BASELINE`. Com baseline ela é `INDETERMINADA/CADEIA_NAO_VERIFICADA` até existir verificação da cadeia baseline→lotes. Os ramos `PARCIAL`/`COMPLETA` do classificador são exercitados por testes, mas nenhum fluxo da 02C os produz.
- Classificação RFB (`cobertura-02c.1`):
  - Sem lote, o resultado é `INDETERMINADA/SEM_LOTE_PROMOVIDO`.
  - Com evidência acima de 2000 versões, `INDETERMINADA/EVIDENCIA_TRUNCADA`.
  - Sem declaração (lote sint-1), `INDETERMINADA/LOTE_SEM_PA_METRICA`.
  - Uma declaração COMPLETA com lote legado, lacuna ou conflito resulta em `PARCIAL`.
  - SAP é sempre `INDETERMINADA` (`SAP_NAO_IMPORTADO`, `03B_PENDENTE`). O combinado nunca é `COMPLETA` e o fechamento completo fica bloqueado. *Substituído pela 03B: o lado SAP passou a ler os lotes promovidos e `03B_PENDENTE` deixou de existir ([ADR 010](010-promocao-sap.md)).*
- Lacunas: solicitações do escopo sem lote em `EXPIRADA`, `ABERTURA_INCERTA` ou `ERRO`, ou `CONCLUIDA` com job `FAILED`, com `updatedAt <= corte`.
- `GET /internal/v1/coverage/evidence` lê sob o lock 727002 compartilhado. O corte padrão é o relógio do banco, e um corte futuro resulta em `409 CUTOFF_IN_FUTURE`. A resposta tem `asOf = corte` e ordem determinística. O hash da evidência pública cobre as versões conhecidas no corte (ordem chave, versão), o que garante a reprodutibilidade (AT-14 na camada de fatos).
- `GET /api/v1/cobertura` é somente leitura, exige sessão e o envelope da 02A, aceita apenas o ambiente `demo` e nunca chama a Receita. Os erros são `404 ESCOPO_SEM_SINCRONIZACAO`, `422 CORTE_FUTURO` e `503` para persistência indisponível ou evidência malformada.

## Recuperação

- A migration `202612050002_cobertura_fatos` é aditiva e não altera lotes nem itens anteriores. Lotes sint-1 ficam sem fatos e sem declaração e nunca são reclassificados.
- Se a migration falhar, use `prisma migrate resolve --rolled-back 202612050002_cobertura_fatos` antes de reaplicar.
- O rollback manual está testado em `apps/persistence/test/fixtures/rollback-0006.sql`: remove as duas tabelas e as duas funções de gatilho e preserva lotes e migrations anteriores. Ele perde os fatos e as declarações gravados desde a 0006, que precisam ser repromovidos a partir do bruto.

## Limitações e pendências

- Schemas oficiais, hash, nomes de campos de PA/métrica/atualização e enums de métrica da Receita ainda não estão confirmados.
- A política fiscal de baseline (o que constitui baseline revisado, quem revisa, como se verifica a cadeia) precisa de validação. Até lá nada é COMPLETA.
- Lacunas derivam do estado atual de `SyncRequest`, sem histórico versionado de estado. Um corte passado pode refletir um estado posterior ao corte.
- O AT-14 cobre só fatos (hash determinístico e diff por chave entre cortes). Execuções do motor e novo run ficam para a 04A.
- A cobertura SAP e o combinado final dependem da 03B. *A 03B classifica o lado SAP de forma conservadora, nunca `COMPLETA` ([ADR 010](010-promocao-sap.md)).*

## Nota da SPEC 02D (ADR 013)

A revisão `sint-2` foi substituída pelo formato oficial. A identidade do fato passa a ser `of1:{origem}:{documento}:{chave}` (débitos/créditos) ou `of1:{tipo}:{numeroDARF}:{sequencial}` (financeiro), com `itemKey` até 128; `originAt` é `atualizacao` (débitos/créditos) ou `geradoEm` (financeiro). A fórmula do `contentHash` e a evidência dos lotes `sint-2` já promovidos não mudam (teste de migration compara a evidência byte a byte). AT-19 no contrato oficial: o schema é fechado, então campo extra isola o lote em quarentena (o bruto continua guardado), em vez da política RETER_BRUTO da `sint-2`.
