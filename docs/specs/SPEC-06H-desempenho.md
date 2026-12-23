# SPEC 06H · Desempenho dos relatórios em volume

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md) · [Homologação (06B)](SPEC-06B-homologacao.md)

**Entrega.** Medir os relatórios, dashboards e a exportação com volume sintético de até 100 mil documentos por feed e PA, ponta a ponta pelo nginx. Depois corrigir, fatia por fatia, só o que a medição reprovar. Sem dado real, sem `cbs-local` e sem mudar regra fiscal. Classe de UI **U0**: os únicos textos novos são a mensagem de exportação em andamento e a de período acima do teto da leitura.

**Entrada.** [04E](SPEC-04E-motor-indicadores.md) (leitura `eav`/`tipado`/`paridade`, exportação contínua S6, medição de 1 milhão de versões), [02H](SPEC-02H-historico-tipado.md) (histórico tipado), [05J](SPEC-05J-relatorios-refatorados.md) (exportação), [05M](SPEC-05M-dashboards.md) (dashboards) e [06A](SPEC-06A-acessos.md) (escopo e auditoria da exportação).

**Rastreabilidade.** RF-05, RF-06, RF-10; marco N4 (desempenho e restauração) e [06B](SPEC-06B-homologacao.md). Evidência de software com dados sintéticos; `aprovacaoFiscal = NAO_APROVADA` não muda.

**Pontos de partida.** harness/perf_relatorios.py (novo), apps/persistence/test/fixtures/historico-volume.mjs, apps/persistence/test/fixtures/carga-volume.mjs (novo), apps/persistence/test/rfbAggregate.perf.mjs, apps/web/nginx.conf, apps/api/cbs/relatorios_api.py (`exportacao_rota`, `_exportacao_continua`), apps/api/cbs/relatorios_exportacao.py (`exportar_continuo`), apps/api/cbs/relatorios_fontes.py (`MAX_PAGINAS`, `CacheReceita`, `chave_cache`), apps/persistence/src/rfbSnapshot.ts (`limit` por linha de fato), apps/persistence/src/rfbAggregate.ts, apps/web/src/pages/reports/export-menu.tsx.

## Metas

Plano aprovado pelo usuário em 2026-12-23, com o volume de referência de 100 mil documentos por feed e PA (nenhum outro informado). Estresse: 1 milhão de versões no histórico tipado.

| Meta | Medida | Limite |
| --- | --- | --- |
| M1 | Agregação SQL no estresse; página de 1000 linhas da lista | ≤ 2 s; ≤ 1 s |
| M2 | `/resumo` e `/documentos` (50 linhas) pelo nginx | P95 aquecido ≤ 2 s; a frio ≤ 15 s, sem 504 |
| M3 | Exportação de 100 mil documentos pelo nginx | ≤ 5 min, com `/api/health` < 1 s durante a geração |
| M4 | Dashboard com 6 PAs (`/dashboard/serie`) | ≤ 5 s aquecido |

## Hipóteses (lidas no código, a confirmar ou refutar pela F0)

1. **Teto do EAV em fatos.** `MAX_PAGINAS × LIMITE_PAGINA` (50 × 1000) conta linhas de fato, porque o `limit` de `rfb-snapshot` é por linha. Com 7 fatos por débito e 12 por crédito, a leitura `eav` (padrão) responderia 503 acima de ~7,1 mil débitos ou ~4,1 mil créditos por PA.
2. **Corte do nginx.** `location /api/` tem `proxy_read_timeout 15s`: uma exportação contínua que leve mais de 15 s até o primeiro byte vira 504.
3. **Vigência por página.** A lista tipada recalcula a vigência (`DISTINCT ON` no escopo inteiro) a cada página do cursor.
4. **Cache e corte explícito.** O corte explícito entra na chave do cache (LRU de 8). Os dashboards leem com o relógio do banco como corte explícito, então nunca acertam e expulsam os relatórios.
5. **Event loop.** `exportar_continuo` monta e escreve as linhas no event loop e atrasa as outras requisições durante a geração.

## Fatias

| Fatia | Escopo | Condição |
| --- | --- | --- |
| F0 · Medição | `harness/perf_relatorios.py`; gerador de volume com créditos e `RfbFactVersion` (o EAV precisa dos fatos); 5, 10, 50 e 100 mil documentos por feed, leituras `eav` e `tipado`: latência fria e aquecida, status, RSS da API, `/api/health` durante a exportação, tudo pelo nginx. Sem mudar o produto. | Sempre |
| F1 · Exportação sem 504 | Regressão vermelha antes (exportação > 15 s pelo nginx). `location = /api/v1/relatorios/exportacao` com `proxy_read_timeout 330s`; escrita das linhas fora do event loop; uma exportação contínua por vez (429 `EXPORTACAO_EM_ANDAMENTO`, com texto na web). Sem job assíncrono. | Parar quando M3 for atendida |
| F2 · Tipado como padrão | No `cbs-local`: migrations 0018–0020, backfill, `CBS_RELATORIOS_LEITURA=paridade` até zero divergência; depois trocar o padrão no compose. Resolve a hipótese 1 para quem usa a leitura padrão. | Depende do usuário |
| F3 · SQL (implementada) | `SET LOCAL work_mem` nas consultas de agregação e lista (medido e descartado, sem ganho); empurrar cursor e limite para dentro da CTE só quando `ordenar = chave` e sem filtros, provando antes que um `itemKey` não muda de chave entre versões. Sem materializar a vigência. | M1 falhou (F0) |
| F4 · Cache do relatório montado (implementada) | Guardar o `Relatorio` montado, com o lote SAP e os vínculos na chave; tirar a montagem dos fatos do event loop. | M2 falhou com 50 mil (F0) |
| F5 · Corte de relógio fora da chave (implementada) | O corte igual ao relógio do banco (dashboards) não entra na chave do cache. | M4 falhou (F0) |
| F6 · Restauração e evidência (implementada) | `pg_dump` + brutos restaurados em projeto descartável; relatório de evidência para a 06B. | Antes da 06B |

## Fronteira

| Camada | Faz | Nunca faz |
| --- | --- | --- |
| nginx | timeout próprio só para a exportação | aumentar o timeout de todo `/api/` |
| FastAPI | montar e escrever o arquivo inteiro antes de entregar; recusar a segunda exportação contínua simultânea | entregar arquivo parcial; guardar fila ou job de exportação |
| Persistência | as leituras existentes | índice, migration ou tabela nova (F0/F1) |
| Web | mostrar o motivo da recusa (429) | repetir a exportação sozinha |

## Critérios de aceite

- **F0.** `harness/perf_relatorios.py` recusa `cbs-local` e origem fora de loopback, carrega só volume sintético (`SINT-VOL-*`) e imprime apenas tamanhos, status e tempos. Imprime uma tabela por tamanho (5, 10, 50 e 100 mil) e por leitura (`eav`, `tipado`) com `/resumo` frio e aquecido (P50/P95), `/documentos` (50), `/dashboard/serie`, exportação (status, tempo e documentos) e RSS da API, medidos pelo nginx.
- **F0.** O gerador de volume grava débitos e créditos no histórico tipado e, com `eav: true`, os mesmos documentos como `RfbFactVersion` (7 fatos por débito, 12 por crédito, forma oficial aceita pelos CHECKs). O `rfbAggregate.perf.mjs` continua funcionando.
- **F0.** Cada hipótese 1–5 sai marcada como confirmada ou refutada com o número medido.
- **F1.** Regressão vermelha antes da correção: exportação que leva mais de 15 s responde 504 pelo nginx (medida pela F0) e o teste estático do nginx exige a location própria da exportação.
- **F1.** Com a correção, a exportação de 100 mil documentos na leitura `tipado` responde 200 pelo nginx, com o mesmo número de documentos da lista, e `/api/health` responde em menos de 1 s durante a geração (M3).
- **F1.** Uma segunda exportação contínua enquanto outra é gerada responde 429 `EXPORTACAO_EM_ANDAMENTO` sem ler dados nem gravar auditoria; a web mostra o texto da recusa. A vaga é liberada em sucesso, erro e cancelamento.
- **F1.** A montagem e a escrita das linhas acontecem fora da thread do event loop (teste), e o arquivo continua sendo entregue só depois de completo (Σ lista = agregação no fim).
- **Teto honesto.** Período acima do teto da leitura responde 422 `RELATORIO_ACIMA_DO_TETO` com `retryable = false` em todas as rotas que montam o relatório, nas três leituras. A web mostra o título "Período acima do limite da leitura", a mensagem do servidor e nenhum "Tentar novamente".
- **F3.** Um `itemKey` com outra chave é recusado pelo banco nas duas tabelas (CHECK, provado por teste). A página por chave é igual à calculada sobre a vigência inteira, nas duas direções, em vários limites e cortes, com empates divergentes e documento de vários registros. Sem estatísticas do lote recém-gravado, 60 mil documentos por chave custam menos do que pela vigência inteira.
- **F4.** Resposta aquecida igual à fria em todas as rotas; uma montagem por escopo, fora do event loop; requisições simultâneas do mesmo escopo leem uma vez; vínculo de fornecedor ou lote SAP novo nunca devolve o relatório antigo; `paridade` nunca guarda.
- **F5.** Com o relógio do banco andando e o mesmo cabeça, dashboards e posição não leem a Receita de novo, mostram o corte da leitura atual e não expulsam o `/resumo`.
- **F6.** `harness/backup_restauracao.py` copia banco e brutos só lendo a origem e restaura apenas em projeto `cbs-restauracao-*` que ainda não existe, removido no fim também em caso de falha. Aprova só com sha256 dos arquivos, contagem e conteúdo por tabela, objetos do banco, migrations, brutos referenciados e `/api/ready` 200; dump vazio, truncado, bruto ausente ou valor diferente reprovam. O guia diz o que o `pg_dump` não cobre e como restaurar de verdade.
- **Paridade.** Instantes que diferem só abaixo de 1 ms = iguais; 1 ms ou mais = `ATRIBUTO` (ver a diferença conhecida na [04E](SPEC-04E-motor-indicadores.md), S3).
- **Geral.** `verify.py`, pytest, testes web, `gate qualidade`, `gate seguranca` e `smoke_relatorios` (`tipado` e `eav`) aprovados. STATE e EVOLUCAO recebem só números medidos nesta execução.

## Recuperação

F0 não muda o produto. Na F1, reverter a location do nginx volta ao corte de 15 s, e reverter `exportar_continuo` volta a escrever no event loop; nenhum dado é gravado ou migrado. F3, F4 e F5 não têm migration, índice nem variável nova: reverter o código volta ao comportamento anterior. Se a persistência voltar sozinha à versão anterior, a API tem de voltar junto (a lista pede páginas de 5000, e a anterior aceita até 1000). Os projetos Docker de medição são descartáveis (`down -v`) e nunca o `cbs-local`.

## Evidência F0 e F1 (2026-12-18)

Projeto descartável `cbs-perf-06h` (`compose.yaml`, porta 18106 em loopback, Docker com 10 CPUs e 8 GB), volume sintético `SINT-VOL-*` em raízes 96/97, débitos e créditos com o mesmo número de documentos, no tipado e no EAV. Tudo medido pelo nginx com `harness/perf_relatorios.py`. Base = produto do HEAD `49f97c9`. O SQL foi medido no `cbs-test` com `rfbAggregate.perf.mjs`.

**Base, leitura `eav` (padrão).**

| Docs/feed | `/resumo` frio | `/resumo` aquecido P50/P95 | `/documentos` (50) P50/P95 | Exportação | RSS da API |
| --- | --- | --- | --- | --- | --- |
| 4.166 | 200 · 6,90 s | 264 / 379 ms | 282 / 316 ms | 200 · 0,30 s | 476 MiB |
| 4.167 | 503 `SERVICE_UNAVAILABLE` · 5,92 s | — | — | 503 | 584 MiB |
| 5.000 | 503 · 7,13 s | — | — | 503 | 603 MiB |
| 10.000 | 503 · 5,75 s | — | — | 503 | 602 MiB |
| 50.000 | 504 (nginx) · 15,0 s | — | — | 504 | 599 MiB |
| 100.000 | 503 · 4,36 s | — | — | 503 | 695 MiB |

Dashboard `eav`: 6 PAs × 4.000 → `/dashboard/serie` 504 aos 15 s (no servidor, 58,7 s e 75,1 s); 6 PAs × 20.000 → 503.

**Base, leitura `tipado`.**

| Docs/feed | `/resumo` frio | `/resumo` aquecido P50/P95 | `/documentos` (50) P50/P95 | Exportação | RSS da API |
| --- | --- | --- | --- | --- | --- |
| 4.166 | 200 · 1,07 s | 241 / 245 ms | 237 / 242 ms | 200 · 0,87 s | 203 MiB |
| 5.000 | 200 · 1,12 s | 311 / 329 ms | 313 / 322 ms | 200 · 1,00 s | 368 MiB |
| 10.000 | 200 · 2,62 s | 586 / 635 ms | 558 / 581 ms | 200 · 2,17 s | 582 MiB |
| 50.000 | 504 (nginx) · 15,0 s | — | — | ver abaixo | 1.623 MiB (pico 1.751) |
| 100.000 | 504 (nginx) · 15,0 s | — | — | ver abaixo | 1.617 MiB |

Dashboard `tipado`: 6 PAs × 4.000 → 200 em 7,54 s, 7,23 s e 7,23 s (nenhum acerto de cache); `/resumo` do PA 6 com 969 ms frio, 209 ms aquecido e 918 ms depois dos dashboards. 6 PAs × 20.000 → 504.

**Exportação isolada (`tipado`, visão Débitos, CSV, API recém-recriada).**

| Docs/feed | Antes · nginx | Antes · servidor | Antes · `/api/health` | Depois da F1 · nginx | Depois · `/api/health` | RSS depois |
| --- | --- | --- | --- | --- | --- | --- |
| 50.000 | 504 · 15,0 s | 23,1 s | máx 57 ms (só os 15 s) | 200 · 24,4 s · 50.000 docs | máx 85 ms · 0 falha em 91 | 115 MiB |
| 100.000 | 504 · 15,0 s | 77,1 s | máx 52 ms (só os 15 s) | 200 · 81,9 s · 100.000 docs | máx 103 ms · 0 falha em 303 | 117 MiB |

Concorrência ao vivo (F1): a segunda exportação durante a de 100 mil respondeu 429 `EXPORTACAO_EM_ANDAMENTO` em 28 ms. A primeira terminou com 200 e 100.000 documentos, e a seguinte respondeu 200.

**SQL (`cbs-test`, EXPLAIN ANALYZE, débitos com 2 versões por documento).**

| Versões | Agregação | 1ª página (itemKey) | 1ª página por chave | Página do meio por chave | Agregação filtrada |
| --- | --- | --- | --- | --- | --- |
| 200 mil | 501 ms | 566 ms | 517 ms | 412 ms | 339 ms |
| 1 milhão | 3.178 ms | 3.540 ms | 3.178 ms | 2.598 ms | 2.292 ms |

**Metas.** M1 reprovada (1 milhão: agregação 3,2 s > 2 s; página 3,2 s > 1 s). M2 atendida no `tipado` até 10 mil (frio ≤ 2,62 s, P95 ≤ 635 ms) e reprovada com 50 mil e 100 mil (504); no `eav`, reprovada acima de 4.166. **M3 atendida depois da F1** (100 mil em 81,9 s, health < 1 s). M4 reprovada (6 PAs × 4.000 no `tipado`: 7,2–7,5 s; com 20 mil, 504).

**Hipóteses.**

| # | Resultado | Número medido |
| --- | --- | --- |
| 1 | Confirmada | `eav`: 4.166 créditos (49.992 fatos) → 200; 4.167 (50.004 fatos) → 503. Achado extra: o `tipado` tem o mesmo teto em documentos (50 páginas × 1.000 registros por feed) na leitura inteira (`/resumo`, `/documentos`), e com 50 mil já passa dos 15 s (504) antes do teto |
| 2 | Confirmada | Exportação de 50 mil: 23,1 s no servidor, 504 no nginx aos 15 s |
| 3 | Confirmada | 1 milhão de versões: página do meio 2.598 ms contra 3.178 ms da primeira; na exportação, 0,23 s por página com 50 mil e 0,39 s com 100 mil (o custo por página cresce com o escopo) |
| 4 | Confirmada | `/dashboard/serie` sem acerto (7,2–7,5 s por chamada); `/resumo` de 209 ms aquecido volta a 918 ms depois de três dashboards (expulso do LRU de 8) |
| 5 | Refutada para a exportação | Antes da F1, `/api/health` com máximo de 52–57 ms durante a exportação (o laço cede a cada página). Achado: 2,27 s de `/api/health` durante um `/resumo` frio de 50 mil no `tipado` concorrente (montagem dos fatos `_fatos_tipados` no event loop) |

**Para quem continua no `eav` (hipótese 1; mensagem corrigida em 2026-12-23, ver abaixo).** Na F1, acima de 4.166 créditos ou 7.142 débitos por PA, `/relatorios` e a exportação mostram "Serviço temporariamente indisponível. Tente novamente." (`SERVICE_UNAVAILABLE`, `retryable = true`), e tentar de novo não resolve. Com 50 mil, o nginx corta antes e a tela mostra "Algo deu errado. Tente novamente." (504 em HTML). A menor correção é uma exceção própria no teto (`FonteReceitaBanco._fatos` e `FonteReceitaTipada._registros`), convertida em um código não repetível, por exemplo `RELATORIO_ACIMA_DO_TETO`, com o texto "Este período tem mais documentos do que a leitura atual comporta. Peça ao administrador a leitura tipada dos relatórios." e o mesmo título na web. Aumentar `MAX_PAGINAS` não serve: com 4,2 mil documentos o `eav` já usa 476 MiB.

**Decisões e desvios.** O nginx ganhou só a location exata da exportação (330 s). A escrita foi para uma thread em lotes de 500 documentos mesmo com a hipótese 5 refutada, porque estava pedida e não piora o `/api/health` (85–103 ms, abaixo de 1 s). A vaga é por processo, porque a API roda um único worker do uvicorn; com vários workers seria preciso uma vaga compartilhada. A F1 parou ao atender M3.

## Evidência F3, F4 e F5 (2026-12-23)

Mesmo ambiente da F0 (`cbs-perf-06h`, porta 18106, só volume sintético, tudo pelo nginx) e SQL no `cbs-test`. "Antes" = HEAD `93c6652` (F1), medido de novo nesta data.

**Leitura `tipado`, pelo nginx.**

| Docs/feed | `/resumo` frio antes | Frio depois | `/api/health` máx no frio | `/resumo` aquecido P95 antes | Depois (débitos; créditos) | `/documentos` (50) P95 antes → depois | RSS antes → depois (pico) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 10.000 | 2,64 s | 1,08 s | 64 ms | 643 ms | 44 ms; 141 ms | 627 → 36 ms | 333 → 223 MiB (223) |
| 50.000 | 504 · 15,0 s | 200 · 4,87 s | 176 ms | — | 315 ms; 556 ms | — → 425 ms | 706 (na falha) → 837 MiB (843) |
| 100.000 | 504 · 15,0 s | 200 · 9,79 s | 515 ms | — | 787 ms; 1,31 s | — → 910 ms | 1.408 (na falha) → 1.341 MiB (1.918) |

| Medida | Antes | Depois |
| --- | --- | --- |
| `/dashboard/serie`, 6 PAs × 4.000 | 10,61 s na 1ª; P50 9,00 s | 2,41 s na 1ª (fria); P50 151 ms |
| `/dashboard/serie`, 6 PAs × 20.000 | 504 (F0) | 10,64 s na 1ª (fria); P50 1,03 s |
| `/resumo` depois dos dashboards (4.000) | 290 ms → 1,51 s (expulso) | 18 → 18 ms |
| Exportação de 50.000 | 24,4 s (F1) | 6,18 s; health máx 331 ms |
| Exportação de 100.000 | 81,9 s (F1) | 13,27 s; health máx 420 ms |

**SQL (`EXPLAIN ANALYZE`, 2 versões por documento).**

| Versões | Agregação antes → depois | Página por chave (1000) antes → depois | Página do meio antes → depois |
| --- | --- | --- | --- |
| 200 mil | 501 → 451 ms | 517 → 43 ms | 412 → 34 ms |
| 1 milhão | 3.178 → 2.140 a 3.350 ms (varia entre execuções) | 3.178 → 280 ms | 2.598 → 240 ms |

**Leitura `eav`** (medida nesta data antes do ajuste final dos escopos, que não muda a leitura dos fatos). Continua com o teto de 50 páginas de fatos. 4.166 créditos por PA: 200, 7,19 s frio e P95 de 49 ms. 4.167 e 10.000: 422 `RELATORIO_ACIMA_DO_TETO` em 10,0 e 10,6 s. 100.000: 422 em 5,3 s. **50.000: ainda 504 do nginx aos 15 s**, porque a leitura do snapshot EAV levou 102,9 s até chegar ao teto; nesse volume a tela não chega a mostrar a mensagem nova. Só a F2 resolve. Dashboard com 6 PAs × 4.000: 504.

**Metas.**

| Meta | Resultado |
| --- | --- |
| M1 | **Parcial.** Página de 1000 linhas por chave ≤ 1 s com 1 milhão de versões: atendida (280 ms). Agregação ≤ 2 s com 1 milhão: **reprovada** (2,1 a 3,4 s); com 200 mil versões, 451 ms |
| M2 | **Atendida** no `tipado` com 100 mil por feed: frio 9,79 s, P95 aquecido de 787 ms (débitos) e 1,31 s (créditos). No `eav`, só até 4.166 créditos por PA |
| M3 | Atendida, com folga maior: 13,27 s e health máximo de 420 ms |
| M4 | **Atendida** no `tipado`, aquecida: 151 ms (6 × 4.000) e 1,03 s (6 × 20.000); a primeira abertura fria leva 2,41 s e 10,64 s |

**Volume suportado hoje:** no `tipado`, até 100 mil registros por feed e PA (teto novo, `MAX_PAGINAS_TIPADA`); acima disso, 422, e a exportação pela chave segue sem teto. No `eav`, o de antes: 4.166 créditos ou 7.142 débitos por PA.

**O que mudou.**

- F3: página por chave escolhida antes da vigência, em faixa contígua de chaves; agregação só com as colunas usadas e uma passada por lote; páginas de até 5000; `temFatosNoPa` do cabeça na ordem do índice (0,9 s → 0,09 s por requisição com 100 mil); escopos com dados (`rfb-scopes`, lidos no começo de cada dashboard e da evolução) saltando pelo índice em vez de varrer os fatos: 0,8 a 1,4 s → 2 ms com 5,9 milhões de fatos. Essa varredura, com o banco sob carga, passava dos 5 s do cliente e virava 503 (visto no smoke). `work_mem` de 64 MB não ajudou e de 256 MB piorou (4,2 s): descartado. Sem índice: a página ficou dentro da M1 sem ele.
- F3, tentativa descartada: escolher a maior atualização por `GROUP BY` e juntar com a tabela baixava a agregação para 1,9 s, mas sem estatísticas do lote recém-gravado virava laço aninhado e não terminava. Não reintroduzir sem resolver isso.
- F4: `CacheReceita` limitado por documentos (250 mil) e por entradas (32); o mesmo tipo guarda o `Relatorio` montado, com lote SAP, corte do cenário e conteúdo dos vínculos na chave; uma leitura por escopo mesmo com requisições simultâneas; leitura, conferência, montagem e cálculo das respostas em thread; os dois feeds em paralelo; fatos da leitura tipada criados só quando pedidos (o detalhe); contexto TLS do cliente HTTP reaproveitado (17 ms por chamada).
- F5: o corte que é o relógio do banco não entra na chave.

**M2 a frio por SQL (item 5 da rodada).** Não foi necessário: com F3–F5 os 100 mil cabem em 9,79 s, e as regras continuam todas na FastAPI. Se o volume passar de 100 mil por feed e PA, o plano é, nesta ordem: (1) KPIs e contagens de `/resumo` sem filtros pela agregação, só em ambiente sem SAP, com a memória de cálculo e os contadores `omitidosZero`, `semValor` e ressalvas vindos de novas colunas da agregação; (2) `/documentos` por página da lista tipada nas ordens que ela entrega; (3) filtros que dependem de parceiro, situação ou idade continuam em memória, com o teto. Cada passo entra com Σ lista = KPI conferido contra a leitura em memória.

**Limitações.** Medido sem recolhimentos no volume: os vínculos de fornecedor são lidos do banco a cada requisição (só o conteúdo entra na chave) e, com dezenas de milhares deles, custam a mais em toda abertura. A paridade não usa o cache do relatório montado e soma o custo das duas leituras. O cache é por processo e começa vazio a cada reinício da API; reserve cerca de 2 GB de memória para ela com escopos de 100 mil.

**Validação.** Vermelhos antes (teto 4 em pytest e 1 arquivo na web; paridade 4; F5 por mutação 2); pytest 1922; persistência 405; web 300; `test:db` 345/345 em `cbs-test` (derrubado); smoke `tipado` e `eav` em `cbs-perf-06h` e `tipado` do zero em `cbs-smoke-06h` (derrubados com `down -v`); `verify.py` e `gate qualidade` aprovados. **`gate seguranca` reprovado só no `npm audit`**: aviso GHSA-f763-mv98-7rv9 em `mysql2`, dependência indireta do CLI do `prisma`, sem mudança de dependência nesta rodada (o sistema usa só PostgreSQL); segredos, ruff e `uv audit` sem achados. A correção (`overrides` ou atualização do Prisma) depende de autorização.

**F2 no `cbs-local` (2026-12-23).** Depois de o usuário recarregar o histórico pendente da demonstração, `comparar_receita` rodou em todos os escopos (demo 2026-11, 14 fatos; homologação 2026-12, 180 fatos; produção sem escopo): 0 divergências. Backup completo antes; `scripts/cbs-real.sh` passa a usar `tipado` por padrão (volta: `CBS_RELATORIOS_LEITURA=eav`); `/api/ready` 200 e relatórios respondendo. O padrão do `compose.yaml` segue `eav` (pendente para instalação nova). A agregação da M1 com 1 milhão de versões fica registrada como não atendida.

## Evidência F6 (2026-12-23)

Procedimento em [Backup e restauração](../BACKUP-RESTAURACAO.md). Origem sintética em projeto próprio (`cbs-restauracao-origem`, carga de demonstração, conciliações e um CSV SAP), PostgreSQL 17.12, tudo em projetos descartáveis já removidos.

| Prova | Resultado |
| --- | --- |
| Backup e restauração sintéticos | 32 tabelas, 4.921 linhas e 22 migrations com conteúdo e objetos iguais; 10 brutos com sha256 conferido e 9 de 9 referências do banco com arquivo; `/api/ready` 200; 22,8 s no total |
| Aplicação sobre o banco restaurado | Mesmo login e 8 respostas dos relatórios iguais (hash, sem corte e `correlationId`); workers leem os 9 brutos dos seus volumes; `smoke_relatorios` aprovado |
| Comandos do guia (`dropdb`, `pg_restore`, tar) | Aprovados em projeto vazio (máquina nova) e sobre um projeto danificado (tabela apagada, vínculos truncados, bruto adulterado), com as mesmas respostas |
| Reprovações esperadas | Dump de 0 byte, dump truncado, bruto referenciado ausente e conteúdo de tabela diferente: saída 1 e projeto removido |
| Dump mais recente do usuário (`pre-06H-F3`, 10:07:58) | Restaura: 32 tabelas, 546 linhas, 22 migrations, nada inválido, `/api/ready` 200, 20,5 s. Contra o `cbs-local` (só `count(*)`): 22 tabelas iguais e 10 com mais linhas hoje, pelo uso depois do backup |

**Achados.** Os dumps guardados até aqui não têm os brutos: o mais recente cita 3 arquivos que não estão nele. Um dos dumps (`pre-06H-F3`, 10:07:37) tem 0 byte, porque o redirecionamento do shell cria o arquivo mesmo quando o `pg_dump` falha; o script só dá o nome final ao backup completo. Os comandos de Rollback com `$F` não funcionavam no zsh e foram trocados por uma função.

**Limites.** O conteúdo do dump do usuário não foi comparado, só contagens. Cofre, AppRoles e `~/.cbs-cofre` ficam fora do script, e a restauração do volume do cofre não foi testada (caminho suportado: recriar e recadastrar). O volume `rfb_raw_data` foi provado com arquivo sintético, sem o `rfb-worker`. Sem agendamento, cifra ou cópia externa do backup. A 06B ainda precisa de TI e Fiscal para retenção, objetivos de recuperação e o aceite do run antigo.

**Validação.** Regressão vermelha antes (módulo inexistente), depois 13/13; `verify.py`, `gate qualidade` (pytest 1922) e `gate seguranca` aprovados. `test:db` não reexecutado: sem mudança em schema, consultas ou produto.
