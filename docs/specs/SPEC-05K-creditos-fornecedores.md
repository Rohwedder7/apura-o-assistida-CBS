# SPEC 05K · Créditos por seção, por fornecedor, por idade e evolução

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** A visão Créditos de `/relatorios` ganha seções na URL (Documentos, Disponíveis, Pendentes, Restrições, Por fornecedor, Por idade e Evolução), a identificação do fornecedor pelos recolhimentos da Receita (`niFornecedor` por `chaveDFE`), a agregação por fornecedor e por idade do documento e a evolução por PA no mesmo corte. Classe de UI U2. Aprovado pelo usuário em 2026-12-18 ("siga com o desenvolvimento").

**Entrada.** [04E · motor de indicadores](SPEC-04E-motor-indicadores.md) (dicionário, leitura tipada, posição no mesmo corte), [02H · histórico tipado](SPEC-02H-historico-tipado.md) (`RfbDarfComposicao` com `niFornecedor`/`chaveDfe`), [05J · relatórios refatorados](SPEC-05J-relatorios-refatorados.md), [ADR 015](../decisions/015-relatorios-receita-do-banco.md) (D7, parceiro derivado da chave) e o [DESIGN.md](../../DESIGN.md) (§3 `/relatorios` com seções, §4 tabela de grupos e faixas).

**Rastreabilidade.** RF-01, RF-06, RF-07, RF-10. Evidência de software; `aprovacaoFiscal = NAO_APROVADA` em toda resposta. Sem migration (índice só se o `EXPLAIN ANALYZE` exigir), sem token, fonte ou raio novos, sem gráfico, sem motion e sem DARF.

**Pontos de partida no repositório.** apps/api/cbs/relatorios.py, apps/api/cbs/relatorios_api.py, apps/api/cbs/relatorios_fontes.py, apps/api/cbs/relatorios_exportacao.py, apps/api/cbs/relatorios_creditos.py (novo), apps/api/cbs/persistence.py, apps/persistence/src/rfbSupplierLinks.ts (novo), apps/api/cbs/rfb_simulator.py, scripts/carregar_demo_relatorios.py, fixtures/relatorios/00123456/rfb-recolhimentos.json (novo), apps/web/src/lib/relatorios.ts, apps/web/src/pages/reports, harness/smoke_relatorios.py.

## Regras (NAO_APROVADA, revisáveis; o Fiscal aceitou seguir as recomendações)

- Disponível = `naoUtilizado.saldoCredor`; pendente = `aApropriar`; apropriado ≠ disponível; a apropriar ≠ liberado.
- Suspenso, inapropriável, prescrito e inutilizável ficam separados, um por vez, sem soma e sem "total indisponível" (inutilizável é da utilização; os outros, da apropriação).
- % de apropriação = Σ apropriado ÷ Σ apurado dos mesmos documentos (apurado 0 = "Não informado"); participação nas pendências = a apropriar do grupo ÷ total a apropriar; 2 casas, `ROUND_HALF_UP`.
- Identificação do fornecedor (só entradas), por precedência: `niFornecedor` dos recolhimentos pela `chaveDFE` → SAP → chave de acesso (ADR 015 D7, só modelo 55/65) → "Não identificado". Divergência entre níveis: vale o de maior precedência, marcado com as alternativas (`parceiro.divergencias`). Divergência dentro do nível: "Não identificado" com motivo, sem descer de nível.
- Grupo por CNPJ de 14 posições, sem nome. Idade = corte do contexto − menor emissão, em dias civis de Brasília; sem emissão ou emissão após o corte = "Sem idade".
- Só entradas com valor > 0 entram nos grupos e faixas; documento em conflito fica fora; Σ grupos (todas as páginas) = total; Σ faixas + sem idade = total. Nunca presumir inadimplência.

## Fatias

| Fatia | Conteúdo | Estado |
| --- | --- | --- |
| S1 | Seções na URL (`secao=`, só em `visao=creditos`) e filtro `somentePositivo` | implementada |
| S2 | Rota interna `supplier-links`, identificação do fornecedor, `GET /creditos/fornecedores`, filtro `grupoFornecedor`, demonstração com recolhimentos | implementada |
| S3 | `GET /creditos/idade` (faixas configuráveis), filtro `idadeFaixa`, `GET /creditos/evolucao`, `MOTOR_VERSAO` | implementada |
| UI | Seções em 390/768/≥1280 px, cartões, tabelas, chips, estados | implementada |

## S1 · seções e somente positivos

- `secao=documentos|disponiveis|pendentes|restricoes|fornecedores|idade|evolucao` na URL só com `visao=creditos`; valor inválido ou fora de Créditos = `documentos` (URL normalizada sem nova entrada de histórico).
- `disponiveis` = lista com indicador `credito_saldo` e `somentePositivo=true`; `pendentes` = `credito_a_apropriar` + `somentePositivo`; `restricoes` = um dos quatro indicadores (`credito_suspenso`, `credito_inapropriavel`, `credito_prescrito`, `credito_inutilizavel`) selecionado por vez, sem soma entre eles.
- `somentePositivo=true` em `/documentos` e `/exportacao` tira da composição os documentos com valor do indicador ≤ 0 ou omitido; exige `indicador` (senão 422 `INVALID`). O rodapé continua = Σ da composição.

## S2 · identificação do fornecedor e Por fornecedor

- Persistência (somente leitura, sem migration): `POST /internal/v1/rfb-history/supplier-links`, corpo estrito `{environment, baseCnpj, corteConhecimento?, cursor?, limit 1..1000}` (campo desconhecido = 400 sem eco) → `{corte, links:[{chave, fornecedores:[ni14]}], nextCursor, cobertura:{lotesOficiais, semHistorico}}`. Feed RECOLHIMENTOS, `chaveDfe` não nula, `knownAt <= corte`; por (`itemKey`, `pa`) vale a maior `originAt` (empates entram todos); agrupado por `chaveDfe` em todos os PAs; keyset pela chave em ordem de bytes. Cobertura: lotes oficiais RECOLHIMENTOS capturados até o corte e quantos não têm histórico tipado. Nunca devolve valores, DARF, tíquete ou NI do contribuinte.
- FastAPI: lê os vínculos no corte de conhecimento do cabeça (`ReceitaCarregada.corte_conhecimento`, nunca o corte SAP do cenário); falha = 503; `identificacao.recolhimentos = COMPLETA | PENDENTE_HISTORICO | SEM_LOTE`. `parceiro.origem` ganha `RECOLHIMENTO`; `parceiro.divergencias:[{origem, cnpj}]` só quando houver (sem recolhimentos, a saída é idêntica à anterior). Vale em todas as telas e na exportação.
- `GET /api/v1/relatorios/creditos/fornecedores` (filtros atuais; `ordenar=a_apropriar|saldo_credor|apurado|apropriado|percentual|documentos|cnpj`, `direcao`, `pagina`, `tamanho`; padrão `a_apropriar desc`, desempate CNPJ) → `{contexto, total, pagina, tamanho, totalPaginas, identificacao, totais, grupos:[{grupo: cnpj14|"NAO_IDENTIFICADO", origens, divergentes, motivos, documentos, apurado, apropriado, saldoCredor, aApropriar, suspenso, inapropriavel, prescrito, inutilizavel, percentualApropriacao, participacaoPendencias}]}`. Agregação sobre `Relatorio.documentos` (eav e tipado; teto de 50 mil mantido).
- `/documentos` e `/exportacao` ganham `grupoFornecedor=<14>|NAO_IDENTIFICADO` (exato, com a mesma elegibilidade dos grupos).
- Demonstração: `fixtures/relatorios/00123456/rfb-recolhimentos.json`; `rfb_simulator.RELATORIOS_FEEDS` e `scripts/carregar_demo_relatorios.py` passam a servir RECOLHIMENTOS.

## S3 · idade e evolução

- `GET /creditos/idade` → `{contexto, dataBase: "EMISSAO", referencia, faixas, bases:{saldo_credor, a_apropriar: {total, documentos, faixas:[{id, de, ate, valor, documentos}], semIdade}}}`. `CBS_AGING_FAIXAS` (padrão `15,30,60,90`) validada no boot (inteiros positivos crescentes) e declarada nos compose. `/documentos` e `/exportacao` ganham `idadeFaixa=<id>|SEM_IDADE`.
- `GET /creditos/evolucao?environment&baseCnpj&paDe&paAte`: até 12 PAs no mesmo corte (reusa a leitura da posição), por PA apurado, apropriado, a apropriar, saldo credor, percentual e cobertura, sem total entre PAs; 422 fora do intervalo.
- Dinheiro em string decimal. Todas as rotas públicas exigem sessão; ambiente real só ADMIN; exportação fora da demonstração = 403 antes de ler (06A). Grupos e faixas não são exportados. `MOTOR_VERSAO` sobe.

## UI

- 390 px: visões → "Seção" como `Select` → Filtros (n) → indicadores em 1 coluna → cartões (fornecedor: CNPJ mono, origem, a apropriar, saldo, %; idade: faixa por linha, bases empilhadas) → `Pager`; alvos ≥ 44 px.
- 768 px: seletor segmentado com quebra, indicadores em 2 colunas, fornecedores em 2 colunas com ordenação por `Select`, idade em 2 tabelas empilhadas, evolução em cartões.
- ≥ 1280 px: tabela de fornecedores (só a região rola, CNPJ fixo, rodapé de totais); idade em 2 tabelas lado a lado; evolução em tabela.
- Clicar num grupo ou faixa leva à lista filtrada com chip removível; Voltar restaura. Estados: carregando, vazio, erro, restrito, selo "Fontes divergentes" (ícone + palavra), aviso de histórico pendente, cobertura incompleta e "Não informado".

## Critérios de aceite

- [x] S1 · `somentePositivo` tira zero e omitido e o rodapé = soma; sem indicador = 422; `secao` inválida normalizada; restrições um indicador por vez, sem soma.
- [x] S2 · banco: vigência (maior `originAt`, empates entram), corte passado, divergência entre fornecedores, escopo isolado, campo desconhecido 400, keyset; `EXPLAIN ANALYZE` medido.
- [x] S2 · precedência recolhimento → SAP → chave e divergências entre e dentro dos níveis; modelo 57 sem chave; a saída nunca deriva de nível inferior quando o superior diverge; sem recolhimentos a saída é idêntica.
- [x] S2 · Σ grupos (todas as páginas) = `/resumo`; denominador zero = `null`; eav = tipado.
- [x] S3 · limites de idade 0/15/16/30/31/60/61/90/91, emissão futura e ausente = sem idade, virada de dia em Brasília; Σ faixas + sem idade = total; `CBS_AGING_FAIXAS` inválida impede o boot; 13 PAs = 422.
- [x] Negativos: 401, 403, 404, 503 `HISTORICO_PENDENTE` em tipado, sem eco, nenhum CNPJ ou valor em log.
- [x] Validação: `verify`, pytest, testes e build web e da persistência, `test:db` no `cbs-test`, `smoke_relatorios` eav e tipado, gates `qualidade` e `seguranca`, inspeção visual em 390, 768, 1366×768 e 1440 px.

## Evidência (2026-12-18, Build S1–S3 e UI)

- **Vermelho antes.** `test_relatorios_creditos_05k.py` falhou na coleta (`ImportError: Vinculos`); `creditos-05k.test.ts` (web) falhou no import (`evolucaoIntervalo`); a rota `supplier-links` não existia (404) antes de `rfbSupplierLinks.ts`.
- **Python** (27 novos): somente positivos (zero e omitido fora, rodapé = soma, sem indicador = 422); restrições separadas; precedência recolhimento → SAP → chave com divergências entre níveis (alternativas SAP e chave) e dentro do nível (recolhimento e SAP, sem descer); modelo 57 sem chave; saída nunca usa recolhimento; sem vínculo a lista é idêntica e sem `divergencias`; grupos 44,44/55,56 HALF_UP; Σ grupos de 3 páginas = `/resumo`; denominador zero = `null`; conflito fora; faixas 0/15/16/30/31/60/61/90/91, emissão após o corte e ausente = sem idade, virada de dia em Brasília; Σ faixas + sem idade = total = resumo; `CBS_AGING_FAIXAS` inválida impede `import cbs.main`; chave nos 4 compose; evolução sem total; 13 PAs e intervalo invertido = 422; API eav = tipado; vínculo lido no corte do cabeça; `COMPLETA`/`PENDENTE_HISTORICO`/`SEM_LOTE`; falha dos vínculos 503; `HISTORICO_PENDENTE` em tipado; 401 sem sessão; 403 de exportação real antes de ler; sem eco; nenhum CNPJ, raiz ou valor no log; exportação com grupo e faixa nas duas leituras.
- **Persistência.** `rfbSupplierLinks.validation.test.mjs` (3, Prisma intocável); `rfbSupplierLinks.db.test.mjs` (7): versão mais nova vence, arquivo atrasado não vence, corte passado reproduz, empate entra inteiro, versão nova sem chave apaga o vínculo, escopo isolado por raiz e ambiente, keyset em ordem de bytes (3 páginas), lote sem histórico em `semHistorico`, corte futuro 409, campo desconhecido 400. `EXPLAIN ANALYZE` da consulta exata com 20 mil composições: 99,5 ms e 49,9 ms (duas execuções); índice novo não adotado (o índice da 02H cobre a partição).
- **Totais.** pytest 1771 (gate qualidade); persistência 401; web 275 e build; `test:db` 326/326 no `cbs-test` (derrubado); `verify.py`, `gate qualidade` e `gate seguranca` aprovados.
- **Smoke isolado** (`cbs-smoke-05k`, porta 18095, recriado do zero por leitura e derrubado com `down -v`): `--leitura tipado` e `--leitura eav` aprovados (6 lotes, RECOLHIMENTOS carregado pelo fluxo real; 4 grupos, Σ = resumo, 2 por recolhimento, 1 divergente, 1 não identificado por divergência; faixas fecham; evolução sem total; 13 PAs 422; lista e CSV do grupo); logs de api, persistence e worker sem CNPJ, chave ou valor.
- **Navegador** (Chromium headless do Playwright por CDP, script fora do repositório, sem avaliação de script na página, loopback e dados sintéticos): 6 telas (fornecedores, idade, evolução, disponíveis, restrições, lista do grupo) em 390, 768, 1366×768 e 1440: sem rolagem horizontal da página, console sem erro ou aviso, 0 requisições fora da origem, `/api` 200, nenhum botão, link, região, tabela ou combobox sem nome. Achado corrigido na mesma rodada: em 1366 a coluna Fornecedor alargava com o motivo do "Não identificado" e empurrava "Saldo credor" e a ação para a rolagem da região; agora a coluna fixa tem 12,5 rem com quebra de linha.
- **Não verificado no navegador:** o clique em grupo ou faixa, o Voltar e o foco após a navegação (cobertos só pelos testes de estado da URL em `creditos-05k.test.ts`); `forced-colors` e zoom 200%.

## Recuperação

Sem migration: reverter o commit remove a rota interna (somente leitura), as rotas `/creditos/*`, os filtros novos e as seções; a identificação volta a SAP → chave. `CBS_AGING_FAIXAS` ausente usa o padrão.
