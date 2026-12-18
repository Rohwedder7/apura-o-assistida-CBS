# SPEC 05L · Caixa (pagamentos e recolhimentos), composição dos débitos, APIs e histórico do documento

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** `/relatorios` ganha a visão **Caixa** (Pagamentos | Recolhimentos, lidos do histórico tipado da Receita por linha de composição de DARF), a visão **APIs** (os quatro feeds com cobertura, última consulta, última ingestão, lotes e pendências), a seção **Composição** na visão Débitos (Σ por campo, origem e modelo) e o **histórico de versões** do documento como seção do drawer. Classe de UI U2. Aprovado pelo usuário em 2026-12-18 ("siga com o desenvolvimento").

**Entrada.** [02H · histórico tipado](SPEC-02H-historico-tipado.md) (`RfbDarfVersao`, `RfbDarfComposicao`, `RfbDebitoVersao`, `RfbCreditoVersao`, `RfbArquivo`, `RfbSchemaDrift`), [04E · motor de indicadores](SPEC-04E-motor-indicadores.md) (vigência D7, `CBS_RELATORIOS_LEITURA`), [05J](SPEC-05J-relatorios-refatorados.md) e [05K](SPEC-05K-creditos-fornecedores.md) (tabela densa, drawer, seções) e o [DESIGN.md](../../DESIGN.md) (§3 `/relatorios`, §4 Caixa e APIs, §10 item 15).

**Rastreabilidade.** RF-01, RF-05, RF-06, RF-07, RF-10. Evidência de software; `aprovacaoFiscal = NAO_APROVADA` em toda resposta. Sem migration (índice só se o `EXPLAIN ANALYZE` exigir), sem token, fonte, raio, gráfico ou motion novos. **Sem DARF**: nenhuma emissão nem histórico de emissão de guia (SPEC 07); `numeroDarf` aparece só como identificador da linha paga.

**Pontos de partida.** apps/persistence/src/rfbDarfLines.ts (novo), apps/persistence/src/rfbHistoryVersions.ts (novo), apps/persistence/src/rfbFeedStatus.ts (novo), apps/persistence/src/routes.ts, apps/api/cbs/relatorios_caixa.py (novo), apps/api/cbs/relatorios_api.py, apps/api/cbs/rfb_historico_leitura.py, apps/api/cbs/persistence.py, apps/api/cbs/relatorios_metricas.py (`MOTOR_VERSAO`), apps/api/cbs/rfb_simulator.py, scripts/carregar_demo_relatorios.py, fixtures/relatorios/00123456/rfb-pagamentos.json (novo), harness/smoke_relatorios.py, apps/web/src/lib/relatorios.ts, apps/web/src/lib/relatorios-caixa.ts (novo), apps/web/src/pages/reports.

## Fronteira

| Camada | Faz | Nunca faz |
| --- | --- | --- |
| Persistência | vigência, filtro, soma, contagem e paginação no SQL; corte de conhecimento | rótulo, contraparte, conflito como regra fiscal, diferença |
| FastAPI | autorização (sessão, ambiente real só ADMIN), validação, rótulos, contraparte, conflito, ausência (`null`), procedência, diferenças (`fecha`, alterações) | SQL; somar perspectivas diferentes |
| Web | só `/api` na mesma origem, schemas estritos, URL | regra fiscal, soma de dinheiro |

Histórico tipado pendente (lote oficial do feed sem `RfbArquivo`) = **503 `HISTORICO_PENDENTE`** nas leituras tipadas novas (Caixa e histórico do documento) em qualquer `CBS_RELATORIOS_LEITURA`. A Composição dos débitos é calculada sobre o mesmo `Relatorio` do `/resumo` e segue a leitura configurada (eav ou tipado; o 503 vale quando a leitura é tipada), para garantir Σ = `/resumo`. A visão APIs mostra `semHistorico` como dado, sem 503.

## Regras (NAO_APROVADA, revisáveis)

- Linha de caixa = uma composição de DARF vigente (`itemKey = of1:tipo:DARF:sequencial`, por PA). Valores **informados**: `total` nunca é recalculado. `fecha = (principal + multa + juros == total)`; a linha que não fecha entra como informada e é sinalizada; `linhasQueNaoFecham` conta todas as páginas.
- Pagamentos (débitos da empresa extintos por DARF: RAD tipo 1 e PCONT tipo 2) e Recolhimentos (CBS recolhida pela empresa como adquirente) **nunca** são somados entre si nem com o débito extinto. Cada perspectiva é uma rota.
- Contraparte: pagamento RAD = `niAdquirente` do DARF; recolhimento = `niFornecedor` da composição; PCONT = `null` (nunca o NI do próprio contribuinte).
- Vencimento: PCONT e recolhimento são `date`; RAD é `date-time` e é exibido no **dia civil de Brasília**. A base de data "vencimento" filtra pelo mesmo dia de Brasília.
- Composição dos débitos: Σ de cada campo (apurado, excedente, inexigível, suspenso, pagamento antecipado, extinto, saldo devedor) por origem e modelo, sem fórmula entre colunas; campo sem registro que o informe = `null`; documento em conflito fora; Σ grupos = indicador do `/resumo` (visão Débitos, sem filtro).
- Histórico do documento: versões vigente e anteriores no corte do cabeça, só Receita, débito e crédito. Reentregas idênticas (mesmo registro, mesma atualização e mesmo vetor de valores, com `null` ≠ `"0.00"`) agrupam em `arquivos`; alterações = campo a campo contra a versão anterior do mesmo registro.

## Fatias

| Fatia | Conteúdo | Estado |
| --- | --- | --- |
| F1 | `darf-lines` (persistência), `GET /caixa/{pagamentos\|recolhimentos}`, fixture de pagamentos e demonstração | implementada |
| F2a | `GET /debitos/composicao` | implementada |
| F2b | `rfb-history/feeds` (persistência), `GET /apis` | implementada |
| F2c | `rfb-history/versions` (persistência), `GET /documentos/{docId}/historico` | implementada |
| UI | Visões Caixa e APIs, seção Composição, histórico no drawer, 390/768/1366/1440 | implementada |

## F1 · Caixa

- **Persistência** `POST /internal/v1/rfb-history/darf-lines`, corpo estrito (campo desconhecido = 400 sem eco): `{environment, baseCnpj, feed: PAGAMENTOS|RECOLHIMENTOS, corteConhecimento?, base: pa|arrecadacao|vencimento, de, ate, tipo?: 1|2, numeroDarf?, chave?, ordenar?: arrecadacao|vencimento|pa|numeroDarf|principal|total, direcao?, pagina? ≥1, tamanho? 1..100}`. `de`/`ate` no formato da base (PA `AAAA-MM` ou data), `de ≤ ate`, senão 400.
  - Vigência: versões com `knownAt <= corte`; por (`pa`, `itemKey`) vence a maior `originAt`, depois a menor `knownAt` e a menor versão do lote, **uma linha só** (`DISTINCT ON`; não o `rank()` dos vínculos, que manteria empates e duplicaria a soma). Empate na maior `originAt` com `valorHash` diferente = linha em conflito: fora da lista e dos totais, contada em `conflitos`. Filtros sobre a versão vigente.
  - Resposta: `{corte, total, pagina, tamanho, totais: {principal, multa, juros, total} | null, naoFecham, conflitos, cobertura: {lotesOficiais, semHistorico}, linhas: [{numeroDarf, tipo, sequencial, pa, dataArrecadacao, vencimentoData|null, vencimentoEm|null, niAdquirente|null, niFornecedor|null, chaveDfe|null, principal, multa, juros, total}]}`. Sem `valorHash`, tíquete, lote ou NI do contribuinte.
- **FastAPI** `GET /api/v1/relatorios/caixa/{pagamentos|recolhimentos}?environment&baseCnpj&base=pa|arrecadacao|vencimento&pa|de&ate&tipo&numeroDarf&chave&ordenar&direcao&pagina&tamanho(≤100)`. `base=pa` aceita `pa` ou `de`/`ate` em PA; bases de data exigem `de`/`ate`; intervalo ≤ 12 meses; `tipo` só em pagamentos. Erro = 422 `INVALID` sem eco. Resposta `{contexto, total, pagina, tamanho, totalPaginas, totais, linhasQueNaoFecham, conflitos, linhas:[{numeroDarf, tipo, sequencial, dataArrecadacao, vencimento, pa, contraparte|null, chaveDfe|null, principal, multa, juros, total, fecha}]}`; sem linhas, `totais = null`. Dinheiro em string.
- **Demonstração.** `fixtures/relatorios/00123456/rfb-pagamentos.json` (RAD e PCONT, multa e juros diferentes de zero, um DARF com dois sequenciais, um PCONT sem chave, uma linha que não fecha); `PAGAMENTOS` em `RELATORIOS_FEEDS` e em `carregar_demo_relatorios.py`. A fixture de recolhimentos não muda.

## F2 · composição, APIs e histórico

- **(a)** `GET /api/v1/relatorios/debitos/composicao?environment&baseCnpj&pa` → `{contexto, campos:[{campo, rotulo}], grupos:[{origem, modelo, documentos, registros, valores:{campo: str|null}, omitidosZero:{campo: n}}], totais:{campo: str|null}, omitidosZero, documentos, conflitos, regras}`. Em Python sobre `Relatorio.documentos` (eav e tipado).
- **(b)** Persistência `GET /internal/v1/rfb-history/feeds?environment&baseCnpj` (query estrita) → quatro feeds sempre: `{feed, cobertura:{state, reasons}|null, consulta:{state, updatedAt, errorCode}|null, ingestao:{version, generatedAt, capturedAt, recordCount}|null, lotes, semHistorico, desvios}`. FastAPI `GET /api/v1/relatorios/apis?environment&baseCnpj` → `{contexto, feeds:[{feed, rotulo, cobertura:{situacao, motivos}|null, consulta:{estado, em, errorCode}|null, ingestao:{versao, geradoEm, capturadoEm, registros}|null, lotes, semHistorico, desvios}]}`. Separa consulta (última solicitação), download/ingestão (último lote gravado) e histórico; estado atual (sem corte); sem tíquete, NI, sha ou URL. `/rfb/monitoramento` não muda.
- **(c)** Persistência `POST /internal/v1/rfb-history/versions` `{environment, baseCnpj, feed: DEBITOS|CREDITOS, pa, chave, corteConhecimento?, cursor?, limit 1..200}` → `{corte, cobertura, versoes:[{itemKey, origem, documento, atualizacao, knownAt, loteId, loteVersao, escritaPor, vigente, conflito, valores}], nextCursor}` (keyset). FastAPI `GET /api/v1/relatorios/documentos/{docId}/historico?environment&baseCnpj&pa` → `{docId, operacao, contexto, versoes:[{atualizacao, conhecidoEm, vigente, conflito, origem, modelo, arquivos:[{loteId, versao, conhecidoEm, escritaPor}], valores:[{campo, rotulo, valor}], alteracoes:[{campo, de, para}]}]}`. `docId` de outro escopo = 404.
- `MOTOR_VERSAO` sobe.

## UI

- Visões: Créditos | Débitos | Saldo | Conciliação | **Caixa** | **APIs**. Caixa tem a perspectiva Pagamentos | Recolhimentos; Débitos ganha Documentos | Composição; o histórico é uma seção (`<details>`) do drawer do documento. Em Caixa e APIs não aparecem os filtros de documentos, os indicadores nem a faixa de contexto do documento; "Exportar" fica desabilitado com o motivo em texto (o bloqueio 06A continua).
- 390 px: `Select` de visão e de seção/perspectiva, cartões em 1 coluna com DARF em mono, composição em `<dl>`, APIs empilhadas, versões em lista, alvos ≥ 44 px. 768 px: cartões em 2 colunas, ordenação por `Select`. 1366×768 e 1440: tabela com só a região rolando, coluna DARF fixa, cabeçalho e rodapé de totais fixos; APIs em tabela de 4 linhas.
- Estados: carregando, vazio, erro, restrito, histórico pendente, "Sem consulta" (nunca 0) e "Não informado".

## Critérios de aceite

- [x] F1 · banco: arquivo atrasado não vence; empate igual conta uma vez; empate divergente = conflito fora dos totais; corte passado; três bases de data (vencimento RAD no dia de Brasília); isolamento por raiz e ambiente; campo desconhecido 400; Σ páginas = totais; `EXPLAIN ANALYZE` medido.
- [x] F1 · API: centavos exatos; linha que não fecha entra informada e sinalizada; vazio = `null`; 401/403/422/503 `HISTORICO_PENDENTE` (nas duas leituras); sem eco e sem CNPJ, DARF ou valor em log; contraparte por perspectiva; nunca soma das perspectivas.
- [x] F2a · Σ por campo, origem e modelo = `/resumo`; eav = tipado; conflito fora.
- [x] F2b · quatro feeds sempre; consulta com falha e lote antigo aparecem separados; lote vazio ≠ sem consulta; sem tíquete, NI ou sha.
- [x] F2c · alterações campo a campo; `null` → `"0.00"` é alteração; reentrega idêntica agrupa; `docId` de outro escopo 404; 503 com histórico pendente.
- [x] Web · URL (visão, perspectiva, base, seção), troca de base, schemas estritos.
- [x] Regressão · resumo, fornecedores, saldo líquido 443,00 e exportação idênticos com a fixture de pagamentos carregada.
- [x] Validação · `verify`, pytest, testes e build web e da persistência, `test:db` no `cbs-test`, `smoke_relatorios` eav e tipado, gates `qualidade` e `seguranca`, inspeção no navegador em 390, 768, 1366×768 e 1440 com clique em detalhe e histórico e o Voltar.

## Decisões de implementação e desvios do plano

- **Composição e omitido.** O campo omitido no arquivo entra como `0.00` (`OMITIDO_ZERO`), igual ao `/resumo`, para manter Σ = resumo; `omitidosZero` conta esses zeros por campo e a tela mostra "omitido na fonte" (achado da inspeção). `null` só quando nenhum registro tem o fato.
- **503 nas visões novas.** Caixa e histórico do documento leem o histórico tipado e dão 503 `HISTORICO_PENDENTE` em qualquer leitura; a Composição segue a leitura do `/resumo` (503 só na tipada); APIs mostra `semHistorico` como dado.
- **Conflito na Caixa.** A linha em empate divergente sai da lista (não só dos totais) e é contada em `conflitos`.
- **Contexto da Caixa.** A cobertura vem da declaração vigente do feed (rota `feeds`); o corte é o relógio do banco na leitura (sem parâmetro de corte).
- **Consulta.** `consulta` ganhou `rotulo` (o estado da `SyncRequest` com texto em pt-BR); estado desconhecido = 503.
- **URL.** `visao=caixa|apis` vira o campo `painel` no estado (as visões de documentos e seus registros ficam intactos); filtros de documentos saem da URL nessas visões. Caixa: `perspectiva`, `base`, `de`, `ate`, `tipo`, `darf`, `chaveDfe`; ordem padrão arrecadação decrescente (só `direcao=asc` vai à URL).
- **Vermelho antes.** Persistência: `rfbDarfLines.validation` 3/4 e `rfbCaixa.db` 10/10 falhando com o `routes.ts` do HEAD; Python: coleta de `test_relatorios_caixa_05l.py` falha sem `cbs.relatorios_caixa`. Web: os testes foram escritos com a lib já criada (sem vermelho registrado).

## Evidência (2026-12-18)

- **Persistência.** `rfbDarfLines.validation.test.mjs` (4, Prisma intocável); `rfbCaixa.db.test.mjs` (10): mais nova vence, atrasado não vence, corte passado, empate igual uma vez, divergente em `conflitos`, `naoFecham`, Σ 3 páginas = totais em centavos, três bases (RAD 2026-08-21T01:30Z = 20/08 em Brasília), filtros tipo/DARF/chave, isolamento raiz/ambiente/feed, `semHistorico`, 409, 400; versões (ordem D7, reentrega, `null` × `0.00`, corte, keyset, conflito); feeds (quatro sempre, consulta ERRO + lote antigo, lote vazio, drift, sem tíquete/sha/NI). `EXPLAIN ANALYZE` 20 mil composições: 12 PAs 78,9–101,2 ms, 1 PA 6,3–7,3 ms; índice novo não adotado.
- **Totais.** pytest 1795 (gate qualidade); persistência 405; web 282 e build; `test:db` 336/336 no `cbs-test` (derrubado); `verify.py`, `gate qualidade` e `gate seguranca` (0 achados em 1129 caminhos) aprovados.
- **Smoke isolado** (`cbs-smoke-05l`, porta 18096, recriado do zero por leitura e derrubado com `down -v`): `--leitura tipado` e `--leitura eav` aprovados com 8 lotes (PAGAMENTOS pelo fluxo real): pagamentos 3 linhas, 23,58 informado, 1 não fecha, Σ páginas = totais, base vencimento 4 linhas, 13 meses 422; recolhimentos 4 linhas 22,00 em rota própria; APIs 4 feeds; composição = resumo; histórico 1 versão; **regressão** resumo (8 totais da 05H), fornecedores (Σ = resumo), saldo líquido 443,00 e exportação iguais com a fixture de pagamentos carregada.
- **Navegador** (Chromium headless do Playwright por CDP, script fora do repositório, sem avaliação de script na página, loopback e dados sintéticos): Caixa pagamentos, recolhimentos e base vencimento, APIs, Composição e drawer com histórico em 390, 768, 1366×768 e 1440: sem rolagem horizontal da página, console sem erro ou aviso, 0 requisições fora da origem, `/api` sem erro, nenhum botão, link, combobox, região, tabela ou campo sem nome; clique em Caixa pela troca de visão e Voltar (768/1366/1440); clique em Detalhes, abertura do histórico e Voltar fechando o drawer (4 larguras). Achados corrigidos na mesma rodada: em 1366 a coluna "Total informado" ia para a rolagem da região (larguras reduzidas, agora cabe); zeros omitidos apareciam como 0,00 sem marca na Composição (agora "omitido na fonte").
- **Não verificado no navegador:** `Select` de visão em 390 por toque (só carregamento por URL), estados de erro/restrito/histórico pendente nas telas novas (cobertos por testes de API e schema), `forced-colors` e zoom 200%.

## Recuperação

Sem migration: reverter o commit remove as três rotas internas (somente leitura), as quatro rotas públicas, as visões e a fixture de pagamentos; os demais relatórios não dependem delas.
