# ADR 010 · Promoção do rascunho SAP em lote versionado

Status: proposta da SPEC 03B, aguardando revisão do solicitante. Nenhuma aprovação fiscal decorre desta decisão. Complementa o [ADR 004](004-identidade-lote-dinheiro-sap.md) (`SapImport`), o [ADR 005](005-jobs-lease.md) (locks e fila), o [ADR 008](008-cobertura-fatos.md) (cobertura) e o [ADR 009](009-leitura-sap-rascunho.md) (rascunho e staging).

## Decisão

- Fronteira: a FastAPI decide a política da confirmação e o envelope público (`cbs/importacoes.py`, `cbs/lotes_sap.py`, `cbs/coverage.py`). O serviço TypeScript executa a promoção numa única transação com locks e é dono da migration (`apps/persistence/src/sapLots.ts`). A FastAPI não acessa PostgreSQL. Não há job nem lease: a confirmação é síncrona; a exclusão mútua vem dos advisory locks.
- Contrato público: `POST /api/v1/importacoes/{id}/confirmacoes?environment&baseCnpj` exige sessão, ambiente `demo` e `Idempotency-Key` (`^[!-~]{1,128}$`; ausente ou inválida = `422 CHAVE_IDEMPOTENCIA_INVALIDA`). O corpo é estrito: `{versaoPrevia, baseVersao, modo, controles:{linhas, totais:[{competencia, metrica, valor, linhas}]}, abrangencia:{competencias, filiais}}`. O campo chama-se `modo` (`SUBSTITUI` | `COMPLEMENTA`), em português como o resto do contrato público. `baseVersao` é obrigatório e pode ser `null` (primeira versão). A resposta é `201` na criação e `200` no replay (`reused: true`).
- Política na API, antes de chamar a persistência:
  - rascunho em processamento = `409 IMPORTACAO_EM_PROCESSAMENTO`; bloqueado ou falho = `422 IMPORTACAO_BLOQUEADA`;
  - `versaoPrevia` diferente do `stagingSha256` finalizado = `409 PREVIA_DESATUALIZADA` (a prévia passou a expor `versaoPrevia`);
  - controles exatos: `linhas` igual às linhas aptas e o conjunto de totais igual ao da prévia (competência, métrica, valor com duas casas e linhas), sem item a mais, a menos ou repetido = senão `422 CONTROLES_DIVERGENTES`;
  - abrangência deve conter toda competência dos totais, sem repetição = senão `422 ABRANGENCIA_INVALIDA`; `COMPLEMENTA` sem `baseVersao` = `422 COMPLEMENTO_SEM_BASE`.
- Transação na persistência (`POST /internal/v1/sap-drafts/:id/promote`), sob os locks 727006 (identidade do rascunho) e 727003 (escopo + layout e escopo inteiro), nessa ordem; o 727007 não é usado. Ordem das verificações:
  1. replay pela chave: `keySha256 = sha256(Idempotency-Key)` (a chave nunca é gravada); mesmo `requestSha256` (JSON canônico do pedido) devolve o lote, outro pedido = `IDEMPOTENCY_CONFLICT`;
  2. replay pelo rascunho: um rascunho promove no máximo uma vez (UNIQUE `draftId`); mesmo pedido com outra chave devolve o mesmo lote (duplo clique), outro pedido = `IMPORTACAO_JA_CONFIRMADA`;
  3. estado, `stagingSha256`, controles e abrangência são conferidos de novo sob lock;
  4. mesmo bruto (sha256) já registrado no escopo + layout, inclusive lote legado da 01A, = `409 BRUTO_JA_PROMOVIDO`. É conservador: outro mapeamento do mesmo arquivo não vira versão nova. A correção exige um novo arquivo (novo bruto, novo rascunho);
  5. `baseVersao` deve ser a maior versão do escopo + layout (inclui legado; `versaoAtual` em `/lotes-sap`) = senão `409 BASE_DESATUALIZADA`. A versão nova é `max + 1` e `previousId` aponta para a versão anterior;
  6. `COMPLEMENTA`: cada competência declarada precisa de cadeia efetiva promovida (`422 COMPLEMENTO_SEM_BASE`) e nenhum fato apto pode repetir (chave do documento, PA, métrica) da cadeia efetiva (`409 SOBREPOSICAO_COMPLEMENTO`).
- Dados: `SapImport` ganha `draftId` (UNIQUE), `previousId` (UNIQUE), `optionsSha256`, `stagingSha256`, `keySha256` (UNIQUE por escopo), `requestSha256`, `mode`, `promotedAt`, `factCount`, `repeatedKeys` e `controls`. Todos nulos (legado 01A) ou todos preenchidos (CHECK). `SapFact` é a cópia de cada linha `APTA` com origem (rascunho, ordinal, aba, linha) e `SapCoverage` (1:1) guarda competências, filiais `TODAS`/`PARCIAIS` e `verified = false` (CHECK). As três tabelas são append-only por gatilho (UPDATE, DELETE e TRUNCATE recusados), inclusive o `SapImport` legado. Um gatilho adiado (fim da transação) e um gatilho por instrução conferem que o lote promovido tem abrangência e exatamente as linhas aptas do próprio rascunho como fatos, e o gatilho de `SapImport` exige rascunho `VALIDADO` coerente e `previousId` igual à versão anterior do escopo + layout.
- `promotedAt` é o relógio do banco truncado em ms + 1 ms, gravado sob o lock 727003, que a evidência de cobertura também toma em modo compartilhado: um corte já servido nunca passa a incluir uma promoção posterior.
- Semântica de versões: `SUBSTITUI` substitui só as competências declaradas; `COMPLEMENTA` acrescenta fatos disjuntos. A cadeia efetiva de uma competência vai do lote mais novo que a cobre até o primeiro `SUBSTITUI`, inclusive. Versões antigas ficam recuperáveis em `GET /api/v1/lotes-sap` (lista por escopo e layout, filtro por competência, paginação), `/{id}` e `/{id}/fatos`; lote legado não aparece (`404 LOTE_SAP_NAO_ENCONTRADO`), mas ocupa versão. `chavesRepetidas` conta chaves repetidas no rascunho (a 03A não as bloqueia) e não impede a promoção.
- Cobertura SAP (`cbs/coverage.py`, `RULES_VERSION` inalterado): a evidência ganha a seção obrigatória `sap` (`promoted`, lotes que cobrem o PA no corte com `facts`/`amount` do PA e da métrica, `truncated`). Em ordem: evidência truncada = `INDETERMINADA/EVIDENCIA_SAP_TRUNCADA`; sem lote promovido = `INDETERMINADA/SAP_NAO_IMPORTADO` (o motivo `03B_PENDENTE` deixa de existir); PA fora de todo lote = `INDETERMINADA/PA_FORA_DA_ABRANGENCIA_SAP`; mais de um layout = `LAYOUTS_SAP_MULTIPLOS`; métrica que o layout não produz = `METRICA_FORA_DO_LAYOUT_SAP`; algum lote da cadeia com filiais parciais = `PARCIAL/FILIAIS_PARCIAIS, ABRANGENCIA_NAO_VERIFICADA`; senão `INDETERMINADA/ABRANGENCIA_NAO_VERIFICADA`. O SAP nunca é `COMPLETA` nesta fase; o combinado continua sendo o pior lado, nunca `COMPLETA`, e o fechamento completo fica bloqueado. `GET /api/v1/cobertura` continua `404 ESCOPO_SEM_SINCRONIZACAO` sem solicitação RFB do escopo, mesmo com lote SAP.
- Sigilo: nenhuma resposta ou log traz `rawRef`, opções, nome do arquivo, a `Idempotency-Key` ou seus hashes.

## Recuperação

- A migration `202612050004_sap_promocao` é aditiva: colunas novas nulas em `SapImport`, duas tabelas, CHECKs, índices e gatilhos. O legado da 01A fica intacto (campos nulos), mas passa a ser append-only.
- Se a migration falhar, use `prisma migrate resolve --rolled-back 202612050004_sap_promocao` antes de reaplicar.
- O rollback manual está testado em `apps/persistence/test/fixtures/rollback-0008.sql`: remove gatilhos, funções, `SapFact`, `SapCoverage`, constraints, **apaga os lotes promovidos** (`draftId` não nulo), as colunas novas e o registro da migration. Rascunhos, staging e o bruto permanecem; após reaplicar, os rascunhos podem ser confirmados de novo.

## Limitações e pendências

- Layout SAP real, métricas por layout e aprovação fiscal continuam PENDENTES; a fixture é sintética (`sap-sint-1`).
- A abrangência (competências e filiais) é declarada pelo operador e não é verificada contra cadastro de filiais; por isso o SAP nunca é `COMPLETA`.
- A correção do mesmo arquivo com outro mapeamento é recusada (`BRUTO_JA_PROMOVIDO`) por conservadorismo; se o Fiscal precisar desse fluxo, a regra precisa de decisão nova.
- AT-21 continua pendente (só a parcela de leitura existe). Autorização por empresa é da 06A. A UI de confirmação e os rótulos das razões novas no frontend não foram implementados (o frontend mostra o código).
- Uma evidência pedida com corte menos de 1 ms depois da confirmação ainda não a inclui (efeito do +1 ms).
