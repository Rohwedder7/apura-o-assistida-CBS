# SPEC 04E · Motor de indicadores fiscais sobre o histórico tipado

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Um dicionário único de métricas fiscais na FastAPI, uma agregação e uma lista tipadas e somente leitura no serviço de persistência sobre as tabelas da [02H](SPEC-02H-historico-tipado.md), e a troca controlada da leitura dos relatórios do EAV para o histórico tipado com modo de paridade. Depois (S4–S7): saldo líquido, posição por competência, exportação pelo motor e remoção do teto de 50 mil documentos.

**Entrada.** [02H · histórico tipado](SPEC-02H-historico-tipado.md) (regra de vigência D7 do [ADR 019](../decisions/019-historico-tipado-rfb.md)), [02F · vigência](SPEC-02F-vigencia.md), [05J · relatórios refatorados](SPEC-05J-relatorios-refatorados.md), [ADR 008](../decisions/008-cobertura-fatos.md) e [ADR 014](../decisions/014-relatorios-conciliacao-documento.md).

**Rastreabilidade.** RF-01, RF-06, RF-07, RF-10. Evidência de software; `aprovacaoFiscal = NAO_APROVADA` em toda resposta. Sem UI nas S0–S3; S4–S5 com UI U1 na visão Saldo (componentes existentes, sem token novo). Sem migration nas S0–S6 (índice novo só se o `EXPLAIN ANALYZE` com volume sintético exigir).

**Pontos de partida no repositório.** apps/api/cbs/relatorios_metricas.py, apps/api/cbs/relatorios.py, apps/api/cbs/relatorios_fontes.py, apps/api/cbs/relatorios_api.py, apps/api/cbs/relatorios_saldo.py, apps/api/cbs/relatorios_exportacao.py, apps/api/cbs/rfb_historico_leitura.py, apps/api/cbs/persistence.py, apps/persistence/src/rfbAggregate.ts, apps/persistence/src/historicoJobs.ts, harness/smoke_relatorios.py.

## Fronteira

- **FastAPI é dona das regras**: dicionário de métricas, fórmulas, rótulos, fórmula do líquido, exclusão de documento em conflito, ausente × zero, cobertura, procedência e o rótulo "calculado pela aplicação". Gera a especificação fechada da consulta e a memória de cálculo. Não acessa o PostgreSQL.
- **TypeScript/Prisma é dono do SQL**: recebe só enums (medida, dimensão, filtro, ordenação, conflito, corte) e valores tipados validados; compila **um** predicado de vigência compartilhado pela agregação e pela lista; mapa fixo medida → coluna em código; nenhum SQL livre; não conhece fórmula fiscal (não soma débito com crédito, não converte nulo em zero).
- **Navegador** usa só `/api` na mesma origem.

## Decisão do Fiscal (adotada em 2026-12-17, revisável)

Saldo líquido = Σ `saldoDevedor` (débitos) − Σ `naoUtilizado.saldoCredor` (créditos), mesma versão vigente e mesmo corte. Pagamentos, extinto e DARF não são descontados de novo; `pedidoRessarcimento` fica fora; documento em conflito sai inteiro; sem DARF; `aprovacaoFiscal` continua `NAO_APROVADA`. Cobertura incompleta: o líquido é **mostrado** quando há dado nos dois feeds, com aviso de cobertura incompleta e memória de cálculo; fica `indisponivel` (com motivo) só se um feed estiver inteiramente sem dado; nunca um lado sozinho como total. Sinal: positivo = a pagar; negativo = saldo credor líquido. Adotada pela instrução "Siga o desenvolvimento"; revisável pelo Fiscal. Implementada na S4.

## Fatias

| Fatia | Conteúdo | Estado |
| --- | --- | --- |
| S0 | Dicionário de métricas (`relatorios_metricas.py`); `ROTULOS`/`INDICADORES` derivados; teste de completude | implementada |
| S1 | `POST /internal/v1/rfb-history/aggregate` (somente leitura; usada pela fonte tipada da S3 para pendência e conferência) | implementada |
| S2 | `POST /internal/v1/rfb-history/rows` com ordenação, filtros e keyset, mesmo predicado da S1 | implementada |
| S3 | `CBS_RELATORIOS_LEITURA = eav \| tipado \| paridade` e fonte tipada dos relatórios | implementada |
| S4 | Saldo líquido com memória de cálculo e regra de cobertura acima | implementada |
| S5 | Posição por competência (intervalo de PAs no mesmo corte) | implementada |
| S6 | Exportação pelo motor tipado (mesmo conjunto da tela) | implementada |
| S7 | Remoção do teto de 50 mil (lista e exportação por keyset no servidor) e aposentadoria do caminho EAV dos relatórios | próxima rodada |

## S0 · dicionário de métricas

- `cbs/relatorios_metricas.py`: `METRICAS` imutável (`MappingProxyType` de `Metrica` frozen) com `id`, `nome`, `significado`, `campo_oficial`, `formula`, `granularidade`, `periodo`, `limitacao`, `teste`, `aprovacao_fiscal = NAO_APROVADA`, `filhos` (componentes de subtotal), `situacao` (`IMPLEMENTADA`/`PLANEJADA`), `operacao`, `fonte`, `grupo`, `visoes`, `metrica_eav`, `coluna_tipada` e `sinal`. Campo obrigatório vazio, aprovação diferente de `NAO_APROVADA`, filho de si mesma ou métrica da Receita sem coluna tipada = `ValueError` na construção.
- Métricas: créditos `credito_{apurado, excedente, apropriado, a_apropriar, suspenso, inapropriavel, prescrito, utilizado, inutilizavel, restabelecido, saldo, pedido_ressarcimento}`; débitos `debito_{apurado, extinto, suspenso, saldo, excedente, inexigivel, pgto_antecipado}`; conciliação `entrada_sap_cbs`, `saida_sap_cbs`, `entrada_delta`, `saida_delta`, `apropriacao_sap`, `apropriacao_delta` (calculadas em Python); planejadas `saldo_liquido` (filhos `debito_saldo`, `credito_saldo`) e `posicao_competencia` (filho `saldo_liquido`), fora de `INDICADORES` até a S4/S5.
- `somaveis(ids)`: só uma operação e nenhum par pai/filho. `TERMOS_SEM_CAMPO["liberado"]` explica que o termo não existe no retorno oficial. Apropriado ≠ saldo credor disponível ≠ a apropriar.
- Sem mudança de números, rótulos, campos, fórmulas, visões ou ordem (comparação byte a byte com a saída anterior).

## S1 · agregação tipada

`POST /internal/v1/rfb-history/aggregate` (POST só pelo corpo, idempotente, nenhuma escrita). Corpo estrito (campo desconhecido = 400 `INVALID`, sem eco):

```
{environment, baseCnpj, feed: DEBITOS|CREDITOS, pa, corteConhecimento?, conflito: "EXCLUIR_DOCUMENTO",
 medidas: [métrica do feed, 1..12, sem repetição], dimensao?: origem|documento, filtros?: {...}}
```

- **Vigência** (ADR 019 D7) numa CTE única: `DISTINCT ON (itemKey)` com `knownAt <= corte`, ordenada por `atualizacao DESC, knownAt ASC, versão do lote ASC`; conflito pela mesma janela do `rfb-snapshot`/`current` (`min(valorHash) <> max(valorHash)` entre as versões empatadas na maior `atualizacao`). `conflito = EXCLUIR_DOCUMENTO` tira todos os registros da mesma chave de acesso no feed e PA. Filtros aplicam-se à versão vigente (nunca a uma versão antiga).
- Resposta: `{corte, lotes[{loteId, versao, escritaPor, registros}], cobertura{lotesOficiais, semHistorico, loteIdsSemHistorico[≤100]}, total{medida: "0.00"|null}, informados{medida: n}, semValor{medida: n}, registros, documentos, conflitos{registros, documentos}, grupos?[{chave, total, informados, semValor, registros, documentos}]}`. `cobertura` é a do histórico tipado (lote oficial do escopo com fato no PA e sem `RfbArquivo`), não a cobertura fiscal. Dinheiro `numeric(18,2)` como string; `NULL` ≠ 0: `total` é `null` quando nenhum registro informa a medida, e `semValor` conta os nulos. A regra "omitido = 0,00" é aplicada pela FastAPI.
- Corte no futuro = 409 `CUTOFF_IN_FUTURE`. Enum hostil (medida, dimensão, filtro, ordenação) = 400 sem eco e sem SQL (teste com Prisma intocável).

## S2 · lista tipada com keyset

`POST /internal/v1/rfb-history/rows` com o **mesmo** construtor de predicado da S1 e `conflito: EXCLUIR_DOCUMENTO | MARCAR` (marcar devolve o registro com `conflitoVersao` e `documentoEmConflito`), `ordenar` (`itemKey` padrão, `chave`, `origem`, `documento`, `emissao`, `atualizacao` ou uma medida do feed), `direcao`, `cursor` opaco e `limit` (1..5000, SPEC 06H). Nulos sempre no fim nas duas direções; desempate por `itemKey`. O cursor carrega ordenação, direção, valor tipado e `itemKey`; cursor de outra ordenação ou malformado = 400 `CURSOR_INVALIDO`.

- Filtros (S1 e S2): `origem[]`, `documento[]`, `chave` (contém, sem diferenciar caixa), `emissaoDe`/`emissaoAntesDe` e `atualizacaoDe`/`atualizacaoAntesDe` (instantes; a FastAPI converte o dia civil de Brasília), `valor{medida, min?, max?}` (string decimal; mín > máx = 400; registro com a medida nula fica fora).
- Registro: `{itemKey, pa, origem, documento, chave, emissao, registro, atualizacao, knownAt, sourcePointer, loteId, loteSha256, loteVersao, loteCapturedAt, escritaPor, valores{coluna: "0.00"|null}, conflitoVersao, documentoEmConflito}`; instantes ISO UTC com microssegundos. Sem NI, tíquete, `rawRef` ou hash de valor.
- Sem teto de 50 mil: a lista percorre qualquer volume por keyset.
- SPEC 06H · F3: `limit` até 5000; com `ordenar = chave`, `conflito = MARCAR` e sem filtros, a página é escolhida antes de calcular a vigência (a chave é parte do `itemKey` por CHECK do banco, então não muda entre versões). Mesmo resultado, provado por teste contra a consulta sobre a vigência inteira.

## S3 · troca de leitura com paridade

- `CBS_RELATORIOS_LEITURA = eav | tipado | paridade` (padrão `eav`; valor inválido impede o boot da API); declarada nos `compose*.yaml` do serviço `api`.
- `FonteReceitaTipada` (`relatorios_fontes.py`): mesmo cabeça (`rfb-snapshot/head`: lote, cobertura, corte), registros pela lista tipada no corte do cabeça (`conflito = MARCAR`), conferência Σ lista = agregação no mesmo corte, e fatos montados como na leitura EAV (omitido = 0,00 `OMITIDO_ZERO`, ponteiro do campo = ponteiro do registro + caminho oficial). Lote oficial com fato no PA e sem histórico tipado = 503 `HISTORICO_PENDENTE` (sem cair para o EAV).
- `paridade`: calcula pelos dois caminhos, devolve o EAV e registra divergência só com contagens, feed e identificadores (`docId`, `loteId`), sem valores fiscais, CNPJ ou chave. Histórico pendente em paridade = registrado como divergência `HISTORICO_PENDENTE` e o EAV segue.
- Chave do cache inclui a fonte (`eav`/`tipado`) e a versão do motor (`MOTOR_VERSAO`). O relatório montado também é guardado (SPEC 06H · F4), exceto em `paridade`, que compara a cada requisição.
- Diferença conhecida de forma: `emissao`/`registro` vêm do histórico como instante UTC (o EAV guarda o texto do arquivo, com o fuso original). A paridade compara instantes; a tela mostra a data.
- Diferença conhecida de precisão (achada em paridade no ambiente do usuário, 2026-12-23): a Receita envia `atualizacao` com microssegundos. O histórico tipado guarda o instante completo; a escrita EAV (`factsOf` em `apps/persistence/src/coverage.ts`, `new Date(originAt)`) ainda trunca `RfbFactVersion.originAt` em milissegundos. A paridade trunca os dois lados em milissegundos (sem arredondar) só para comparar: diferença abaixo de 1 ms = igual; de 1 ms ou mais continua `ATRIBUTO`. Os dados e a leitura tipada não mudam. Consequência: duas versões do mesmo registro dentro do mesmo milissegundo são empate no EAV (vence a conhecida antes e, com valores diferentes, `CONFLITO_VERSAO`) e ordenadas no tipado (vence a mais nova). Nesse caso a paridade acusa a diferença, e o tipado é o correto.

## S4 · saldo líquido

- `cbs/relatorios_saldo.py` (puro): `Acumulador` documento a documento sobre os MESMOS documentos do relatório (leituras `eav` e `tipado`); `saldo_liquido(documentos, relatorio)`. Valor = Σ `debito_saldo` − Σ `credito_saldo`; extinto, pagamentos e `pedidoRessarcimento` não entram; documento em conflito (`CONFLITO_VERSAO`) não tem registro e fica fora.
- `GET /resumo?visao=saldo` ganha `saldoLiquido {id, rotulo: "Saldo líquido do período", valor, situacao: disponivel|indisponivel, motivo: SEM_DADO_DEBITOS|SEM_DADO_CREDITOS|SEM_DADO_NOS_DOIS_FEEDS|null, sinal: A_PAGAR|SALDO_CREDOR_LIQUIDO|ZERO|null, avisos: [COBERTURA_INCOMPLETA], ressalvas, origemCalculo: CALCULADO_PELA_APLICACAO, valorARecolher: false, memoriaCalculo}`; as outras visões não o trazem.
- `memoriaCalculo {indicadorId, formula, camposOficiais, escopo{ambiente, pa, abrangencia: PERIODO_COMPLETO}, corte, versaoDoMotor, cobertura{situacao, entrada, saida}, documentosIncluidos{debitos, creditos}, documentosFora{conflito, semValor, ambiguo}, parcelas[{medida, valor}], rotulo, aprovacaoFiscal: NAO_APROVADA, limitacao}`. `semValor` = documento sem registro da Receita (ex.: só SAP); `ambiguo` = ambíguo sem valor da Receita que não é conflito; documento com mais de um registro entra com a ressalva `INCLUI_REGISTROS_SEM_REGRA` (como nas parcelas).
- **Período inteiro**: os filtros da tabela não mudam o líquido (a memória diz `PERIODO_COMPLETO`). `indisponivel` só quando um feed não tem nenhum documento com valor; a parcela ausente fica `null`, nunca 0,00.
- Dicionário: `saldo_liquido` ("Saldo líquido do período") e `posicao_competencia` passam a `IMPLEMENTADA`, continuam fora de `INDICADORES` (nunca somáveis com as parcelas). `MOTOR_VERSAO = 04e-s6.1` (cache e memória).
- UI (U1): bloco "Saldo líquido do período" abaixo das duas parcelas na visão Saldo (valor exato, sinal por palavra, "Calculado pela aplicação", "Regra do Fiscal revisável, não aprovada", `Alert` de cobertura incompleta) e `<details>` "Memória de cálculo do saldo líquido". 503 `HISTORICO_PENDENTE` tem título e texto próprios no resumo, na lista e na exportação (protocolo mantido).

## S5 · posição por competência

- `GET /api/v1/relatorios/posicao?environment&baseCnpj&paDe&paAte` (sessão; real só ADMIN): até 12 PAs de calendário (intervalo invertido ou maior = 422), PAs com dados no intervalo (nenhum = 404). Um cabeça fixa o corte (relógio do banco) e cada PA é lido com esse corte explícito (`carregar(..., corte)` nas três fontes; o corte entra na chave do cache). Só o lado Receita.
- Por PA: `estoque {debitoSaldo, creditoSaldo, saldoLiquido{valor, situacao, motivo, sinal}}` e `movimento {debitoApurado, creditoApurado}`, `cobertura` e `memoriaCalculo`; sem total, `regras {estoqueEMovimento: NUNCA_SOMADOS, entrePAs: SEM_ACUMULO, paiEFilho: SEM_DUPLA_CONTAGEM}`, `limitacoes [COBERTURA_POR_FEED_SEM_PA, SEM_TOTAL_ENTRE_PAS]`.
- UI: painel "Posição por competência" na visão Saldo (12 PAs até o escolhido): tabela com grupos "Estoque no corte" e "Movimento do PA" (≥768 px) e cartões por PA abaixo disso; notas visíveis sobre não somar, corte de conhecimento comum e cobertura por feed. Gráficos ficam na 05M.

## S6 · exportação sem teto pela lista tipada

- Leitura `tipado` com `ordenar` ausente ou `chave`: `FonteReceitaTipada.percorrer` → `Percurso` (relatório-base sem documentos + gerador). Por feed, a agregação no corte do cabeça diz se há histórico pendente (503 próprio) e dá os totais; a lista (`conflito = MARCAR`, `ordenar = chave`) é seguida pelo cursor até o fim, **sem `MAX_PAGINAS`**; registros da mesma chave são contíguos e viram um documento pelo mesmo `documento()` do relatório inteiro; as chaves só do SAP são intercaladas; entradas e saídas são intercaladas pela chave (empate: entrada antes, como a ordenação estável da lista). Σ lista = agregação conferida no fim; chave fora de ordem ou conflito incoerente = 503.
- `exportar_continuo`: mesmo predicado (`aceita`), mesmo indicador e mesma linha de `exportar`; arquivo em `SpooledTemporaryFile` (memória até 8 MiB, depois disco) e entregue só no fim (`StreamingResponse` do arquivo pronto); falha = 503 sem arquivo. Sem ordenação escolhida, a ordem é a da chave (crescente) e o contexto diz isso.
- Persistência: ordenação `chave` da `/rows` passa a `COLLATE "C"` (ordem de bytes = ordem do Python), sem migration.
- Visão saldo: contexto do CSV/XLSX traz "Saldo líquido do período", sinal, fórmula, cobertura e documentos (nas duas leituras).
- Mantidos: 403 `EXPORTACAO_BLOQUEADA_ATE_06A` fora da demonstração antes de ler; leitura `eav` e ordenações que o cursor não entrega seguem o caminho em memória com `LIMITE_EXPORTACAO` (50 mil) e `MAX_PAGINAS` (S7); XLSX passou ao modo de escrita contínua do openpyxl nos dois caminhos (toda célula texto `@`).

## Critérios de aceite

- [x] S0 · teste de completude vermelho antes do módulo; cada métrica com todos os campos; `ROTULOS`/`INDICADORES` derivados sem mudar números, rótulos, fórmulas, visões ou ordem; pai e filho nunca somados; apropriado ≠ disponível ≠ a apropriar ≠ liberado.
- [x] S1 · agregação respeita a vigência D7 (versão mais nova vence; arquivo atrasado não vence; empate divergente = conflito e documento fora), `NULL` ≠ 0, corte passado reproduz o estado, enum hostil não vira SQL, campo desconhecido = 400, pendência de histórico listada.
- [x] S1 · `EXPLAIN ANALYZE` com 200 mil e 1 milhão de registros sintéticos medido; índice novo só se exigido.
- [x] S2 · Σ da lista paginada completa = total da agregação em vários filtros e ordenações; ordem estável entre páginas; volume acima de 50 mil documentos percorrido.
- [x] S3 · flag validada no boot e nos compose; paridade EAV × tipado idêntica nos cenários 02F (versão mais nova vence 100,00 e não 80,00) e 02H (empate divergente = conflito); `tipado` com lote sem histórico = 503 `HISTORICO_PENDENTE`; log de divergência sem valor fiscal; `smoke_relatorios` aprovado com `CBS_RELATORIOS_LEITURA=tipado`.
- [x] Gates `qualidade` e `seguranca` aprovados; `test:db` em `cbs-test` descartável.
- [x] S4 · débito 100,00 e saldo credor 30,00 = 70,00 a pagar; credor maior = negativo (saldo credor líquido); conflito tira o documento; só um feed = `indisponivel` com motivo; ausência não vira zero; extinto, pagamentos e `pedidoRessarcimento` não alteram; memória com fórmula, corte, cobertura, rótulo e `NAO_APROVADA`; leituras `eav` e `tipado` iguais (443,00 no cenário 05H).
- [x] S5 · estoque e movimento nunca somados, sem total entre PAs, todos os PAs no mesmo corte, cobertura por feed declarada como limitação, 503 `HISTORICO_PENDENTE`.
- [x] S6 · exportação contínua tipada = exportação em memória e = lista (ordem pela chave) em 6 combinações de visão, filtro e indicador; passa do teto de páginas da leitura inteira; teto de 50 mil mantido no EAV; Σ divergente = 503 sem arquivo; 403 fora da demonstração antes de ler; ordem de bytes da chave no PostgreSQL.
- [x] UI U1 da visão Saldo inspecionada em 390, 1366 e 1440 px (Chromium headless do Playwright por CDP, loopback, dados sintéticos).

## Evidência (2026-12-18, Build S0–S3)

- **Vermelho antes.** `test_relatorios_metricas.py` (S0) e `test_relatorios_fonte_tipada.py` (S3) falham na coleta sobre o HEAD `a2ae6fb` (worktree temporário: `ModuleNotFoundError cbs.relatorios_metricas`, `ImportError MOTOR_VERSAO`). As rotas da S1/S2 não existiam (404); o vermelho delas não foi executado separadamente.
- **S0.** `INDICADORES`, `ROTULOS`, `ORDEM_VISAO` e `ORDEM_CREDITOS/DEBITOS` comparados byte a byte com a saída anterior (JSON ordenado idêntico; ordem de `INDICADORES` preservada). 38 testes do dicionário.
- **S1/S2.** `rfbAggregate.validation.test.mjs` (5, Prisma intocável: enums hostis, campo desconhecido, cursor forjado, medida de outro feed, filtro incoerente); `rfbAggregate.db.test.mjs` (5): 02F (170,00 = 100,00 + 70,00, nunca 80,00; arquivo atrasado fora dos lotes; corte anterior = nulo e zero registros; paridade com o `rfb-snapshot` no mesmo corte, 14 fatos × 2 registros), 02H (empate divergente tira os dois registros da chave; empate igual vence o primeiro lote; paridade de chaves em conflito com o snapshot), nulo ≠ 0 (`total` nulo, `semValor`), dimensão, crédito, pendência de histórico, corte futuro 409 e escopo isolado; Σ da lista paginada (limite 4) = agregação em 9 combinações de filtro e ordenação, nulos no fim, ordem igual com páginas de 3 e de 1000; 60 mil documentos em 60 páginas (Σ = total).
- **Volume (EXPLAIN ANALYZE das consultas exatas, `rfbAggregate.perf.mjs`, 2 versões por documento, PostgreSQL 17 do `cbs-test`, work_mem padrão).** 200 mil versões: agregação 486 ms, 1ª página da lista 525 ms, lista por valor 527 ms, agregação filtrada 343 ms. 1 milhão: 3.739, 3.326, 3.279 e 2.288 ms. Forma inicial do SQL: 990/769 ms (200 mil) e 4.426/3.953 ms (1 milhão); a janela de empate como grupo de pares na ordem do `DISTINCT ON`, o conflito por junção com o conjunto de chaves em conflito e as contagens distintas por hash reduziram a agregação em ~50% em 200 mil. **Índice novo não adotado**: em 200 mil o índice da 02H já entrega a ordem (varredura de 30 ms); o custo é a vigência calculada na hora (janela + `DISTINCT ON`) e ordenações que vão a disco com o work_mem padrão; em 1 milhão o planejador prefere varredura paralela com ordenação em disco (117 MB). No teste de 60 mil documentos a lista inteira custa ~13 s (60 páginas, a vigência é recalculada a cada página): é a dívida que a S7 resolve (keyset empurrado para a varredura ou vigência materializada).
- **S3.** `test_relatorios_fonte_tipada.py` (16): cenário golden da 05H em `tipado` idêntico ao `eav` em resumo, lista e detalhe das 4 visões nos 3 escopos (o fake deriva o tipado do `historico` do parser, codificação independente dos fatos); totais 505,00/150,00/130,00 e 633,00/573,00; paridade devolve o EAV e registra `IGUAL`; divergência injetada registra `DEBITOS:VALOR:1` com `docId` e `loteId`, sem chave, raiz ou valor; lote sem histórico = 503 `HISTORICO_PENDENTE` em resumo, lista e exportação, e 200 com registro em paridade; 02F/02H na forma dos dados (107,00 e nunca 80,00; K2 `ambiguo`/`CONFLITO_VERSAO`; omitido 0,00 `OMITIDO_ZERO`; emissão com fuso diferente comparada como instante); Σ lista ≠ agregação e teto = indisponível; flag inválida impede `import cbs.main`; chave nos 4 compose; cache separado por fonte e `MOTOR_VERSAO`; cliente envia só a especificação fechada e recusa campo inesperado.
- **Smoke Docker isolado** (`cbs-smoke-04e`, porta 18094, recriado do zero a cada rodada e derrubado com `down -v`; `cbs-local` intocado). Rodada `CBS_RELATORIOS_LEITURA=tipado`: `smoke_relatorios.py --leitura tipado` aprovado (chave conferida no container, nenhum lote oficial sem `RfbArquivo`, 8 totais iguais aos da 05H, 12 documentos, ordenação estável em 6 páginas, rodapé = indicador, CSV/XLSX, ambiente real 403, escopo vazio 404). Rodada `paridade`: smoke aprovado e 16 comparações `relatorio_paridade resultado=IGUAL divergencias=0` no log da API, nenhuma divergente.
- **Totais da execução.** `verify.py` aprovado (35 SPECs); pytest 1718; persistência 398 (`npm test`); web 264; `test:db` 318/318 no `cbs-test` descartável (derrubado); `gate qualidade` e `gate seguranca` aprovados (0 achados em 1100 caminhos).

## Evidência (2026-12-18, Build S4–S6)

- **Vermelho antes.** `test_relatorios_saldo_liquido.py` falhou na coleta (`ImportError exportar_continuo`; `cbs.relatorios_saldo` inexistente); com o domínio S4 pronto e as rotas ainda não ligadas, 5 testes de rota (S5 e S6) vermelhos (`/posicao` 404, exportação tipada 422 no teto). `saldo-liquido-04e.test.ts` (web) falhou no import. `rfbAggregate.db.test.mjs` "ordem por chave = ordem de bytes" vermelho no `cbs-test` antes do `COLLATE "C"` (collation do banco ≠ bytes).
- **Testes.** pytest 1744 (26 novos em `test_relatorios_saldo_liquido.py`); persistência 398; web 269 (5 novos) e build; `test:db` 319/319 no `cbs-test` descartável (derrubado).
- **Volume** (`rfbAggregate.perf.mjs`, nova linha "lista por chave (exportação)", `MARCAR`): 200 mil versões 538 ms por página; 1 milhão 3.314 ms por página (agregação 3.423 ms). Sem otimização nesta rodada: a vigência é recalculada a cada página, então a exportação contínua de 500 mil documentos levaria ~500 páginas × 3,3 s ≈ 28 min. Pendência da 06H/S7 (keyset empurrado para a varredura ou vigência materializada).
- **Smoke isolado** (`cbs-smoke-04e`, porta 18094, recriado do zero, derrubado com `down -v`): `--leitura tipado` aprovado (saldo líquido 443,00 `A_PAGAR` `NAO_APROVADA`; posição 2 PAs no mesmo corte, sem total; exportação pela chave = lista; real 403; log da API com `OK_CONTINUA` em csv e xlsx); `--leitura eav` aprovado (mesmos números; só `OK` em memória).
- **Navegador** (Chromium headless do Playwright via CDP, script fora do repositório, sem avaliação de script na página): 390, 1366 e 1440 px sem rolagem horizontal, console sem erro ou aviso, 0 requisições fora da origem, `/api` 200 (resumo, documentos, posição), nenhum botão, região ou tabela sem nome. Achado corrigido na mesma rodada: em 390 px a tabela da posição escondia "Saldo líquido" na rolagem da região; agora cartões por PA abaixo de 768 px; o corte da posição passou a ser rotulado "corte de conhecimento da Receita" (o contexto mostra o corte declarado do cenário).
- **Gates.** `gate qualidade` e `gate seguranca` aprovados (0 achados em 1104 caminhos).

## Fora do escopo desta rodada

Remoção do teto de 50 mil na lista e na exportação ordenada por outras colunas e aposentadoria do caminho EAV (S7: depende de paridade zero no `cbs-local` e de decisão do usuário), custo da vigência por página (06H), gráficos da posição (05M), DARF (07), dado real em exportação (06A). Troca da leitura em produção só depois de paridade zero no `cbs-local`.

## Recuperação

Sem migration: `CBS_RELATORIOS_LEITURA=eav` (padrão) restaura a leitura anterior sem reiniciar dados (e desliga a exportação contínua); reverter o commit remove as rotas internas novas (somente leitura), `/posicao` e o saldo líquido, e o dicionário volta a ser literal em `relatorios.py`. O `COLLATE "C"` só muda a ordem da `/rows` por chave.
