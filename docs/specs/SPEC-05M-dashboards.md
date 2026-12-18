# SPEC 05M · Dashboards (`/dashboards`)

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Rota nova `/dashboards`, com menu próprio, filtros globais na URL e seis abas (Visão geral, Créditos, Fornecedores, Débitos, Conciliação, Integrações). Todo número vem calculado do FastAPI; a web não soma dinheiro. Todo indicador tem drill para `/relatorios` filtrado (→ documento → histórico; Voltar restaura). Classe de UI **U2**. Aprovado pelo usuário em 2026-12-18 ("Aprovado"), depois da 06A (commit `718f9a6`).

**Entrada.** [04E](SPEC-04E-motor-indicadores.md) (saldo líquido, posição por competência, leitura `eav`/`tipado`), [05K](SPEC-05K-creditos-fornecedores.md) (fornecedor, idade, evolução), [05L](SPEC-05L-caixa-debitos-apis.md) (composição, caixa, APIs, histórico), [06A](SPEC-06A-acessos.md) (escopo por raiz na política central) e o [DESIGN.md](../../DESIGN.md) (§3 `/dashboards`, §4 Dashboards, §10 item 16).

**Rastreabilidade.** RF-01, RF-05, RF-06, RF-07, RF-10. Evidência de software; `aprovacaoFiscal = NAO_APROVADA` em toda resposta. Sem Prisma, migration ou rota interna nova; sem cor, token, fonte ou raio novos; sem motion.

**Pontos de partida.** apps/api/cbs/relatorios_dashboard.py (novo), apps/api/cbs/relatorios_api.py (`FontesRelatorio.posicao`, rotas), apps/api/cbs/relatorios.py (`Filtros.estagio_apropriacao`), apps/api/cbs/access.py (`POLICY`), apps/api/tests/test_relatorios_dashboard_05m.py (novo), apps/api/tests/test_acesso_empresa.py, harness/smoke_relatorios.py, apps/web/src/lib/dashboards.ts (novo), apps/web/src/lib/relatorios.ts (`estagioDocsState`, filtro), apps/web/src/lib/routes.ts, apps/web/src/main.tsx, apps/web/src/components/shell/nav.tsx, apps/web/src/pages/dashboards/ (novo).

## Fronteira

| Camada | Faz | Nunca faz |
| --- | --- | --- |
| Persistência | as leituras existentes (snapshot, histórico tipado, vínculos, feeds, darf-lines) | nada novo |
| FastAPI | séries, comparação, ranking, concentração, matriz, aging, contagens e percentuais em `Decimal`; ausência = `null`; escopo (06A) | somar movimento com estoque, somar PAs, somar pagamentos com extinto |
| Web | só `/api` na mesma origem, schemas estritos, URL, geometria do gráfico em `bigint` (inteiro 0..10000) | regra fiscal, soma de dinheiro, URL de drill montada à mão |

## Contratos (GET sob `/api/v1/relatorios`, política `ESCOPO`, query `environment`, `baseCnpj`, `pa`)

1. **`/dashboard/serie?janela=6|12`** → `{contexto, pas:[{pa, situacao, cobertura, credito:{apurado, apropriado, aApropriar, saldoCredor, percentualApropriacao, suspenso, inapropriavel, prescrito, inutilizavel}, debito:{apurado, extinto, suspenso, saldo, excedente, inexigivel, pgtoAntecipado}, saldoLiquido:{valor, situacao, motivo, sinal}, apropriacao:{sem, parcial, total, naoInformado}}], comparacao:{paAtual, paAnterior|null, paAnteriorCalendario, itens:{id:{atual, anterior, delta, percentual|null}}}, limitacoes}`. Janela = meses de calendário terminando em `pa`; PA sem lote = `situacao: "sem_dados"` e todos os valores `null`.
2. **`/dashboard/fornecedores?janela&base=saldo_credor|a_apropriar&top=10|20&grupo=`** → `{contexto, base, top, total, ranking:[{grupo, valor, participacao, documentos, divergentes}], outros:{valor, grupos}, concentracao:{top5, top10, top20}, matriz:{pas, linhas:[{grupo, valores:{pa: str|null}}]}, aging:{faixas, linhas:[{grupo, valores:{faixa: str|null}, semIdade}]}, evolucaoGrupo:{grupo, pas:[...]}|null, identificacao}`.
3. **`/dashboard/conciliacao?janela`** → `{contexto, disponivel, motivo: "SEM_SAP"|null, contagens, percentualConciliado, naoComparaveis, valores:{entrada:{receita, sap, delta}, saida}, porFornecedor[≤20], porPa[]}`.
4. **Filtro novo** `estagioApropriacao=SEM|PARCIAL|TOTAL|NAO_INFORMADO` em `/documentos`, `/resumo` e `/exportacao` (só `visao=creditos`; fora dela = 422).

Erros: sessão ausente 401; sem vínculo ou raiz alheia 404 idêntico ao inexistente (política central); entrada inválida 422 `INVALID` sem eco; nenhum PA da janela com lote 404 `RELATORIO_ESCOPO_SEM_DADOS`; `HistoricoPendente` 503 `HISTORICO_PENDENTE`; fonte indisponível 503 (nunca total parcial). Log só com resultado, contagem e latência.

## Regras (NAO_APROVADA, revisáveis)

- **KPI = indicador.** Cada valor da série é `INDICADORES[id].valor` somado sobre os documentos do PA, a mesma função do `/resumo` e do rodapé de `/documentos`; ausência = `null`, nunca `0.00`.
- **Comparação.** Anterior = mês de calendário anterior a `pa`. `delta = atual − anterior` só com os dois valores; `percentual = delta ÷ |anterior| × 100` (2 casas, HALF_UP), `null` com anterior zero ou ausente. `paAnterior = null` quando o mês anterior não tem lote.
- **Estágio da apropriação** (por documento de crédito com registro; conflito fora): apurado ou apropriado ausente = `NAO_INFORMADO`; apropriado ≤ 0 = `SEM`; 0 < apropriado < apurado = `PARCIAL`; apropriado ≥ apurado = `TOTAL`. Omitido na fonte = `0.00` (ADR 013 D9), como no `/resumo`.
- **Ranking e concentração.** Grupo = fornecedor da 05K (recolhimento → SAP → chave; `NAO_IDENTIFICADO`), só créditos elegíveis (algum valor > 0). Valor do grupo = Σ da base nos documentos do grupo; `total` = Σ de todos os grupos; `Σ ranking + outros = total`; `concentracao.topN = Σ topN ÷ total × 100` (`null` com total zero ou ausente); participação = valor ÷ total.
- **% conciliado** = conciliado ÷ (conciliado + divergente + só Receita + só SAP), por quantidade de documentos; pendente, ambíguo e não comparável ficam à parte (`naoComparaveis`, `contagens`). Denominador zero = `null`.
- **Movimento × estoque.** Movimento (apurado, extinto, pagamentos) e estoque (saldo devedor, saldo credor, a apropriar, saldo líquido) em grupos rotulados, nunca somados; sem total entre PAs; pagamentos (`/caixa/pagamentos`, só totais) nunca somados com o extinto; "atualização" não é "liberação".
- **Aging** pela emissão (dias civis de Brasília até o corte do relatório do PA, `CBS_AGING_FAIXAS`), só valores > 0, igual a `/creditos/idade`.
- **Corte e drill.** A série reusa `FontesRelatorio.posicao` (um corte do banco para todos os PAs, só Receita). Fornecedores e conciliação usam a mesma leitura com `completo=True`: vínculos lidos **uma vez** no corte para todos os PAs e, por PA, o lote SAP e o corte do cenário como em `relatorio()`; o corte de cada PA é declarado (`contexto.cortes`) e é o mesmo do `/relatorios` daquele PA, para que cada célula feche com o drill.
- **Ambiente real.** Conciliação `disponivel = false`, `motivo = "SEM_SAP"`, sem contagens nem valores (não há SAP fora da demonstração). PA da demonstração sem lote SAP também = `SEM_SAP`.

## Fora do escopo (declarado na tela)

SAP real; "saldo exigível" (a tela mostra **saldo devedor**); "liberado"; cobertura por competência (a cobertura é por feed, sem PA); rejeitados (desvio de schema não é rotulado como rejeitado); DARF; exportação do dashboard.

## UI

- Menu próprio "Dashboards" (`/dashboards`, `fiscal.view`). Filtros globais na URL: `ambiente`, `raiz`, `pa`, `janela=6|12` (padrão 6), `aba=visao|creditos|fornecedores|debitos|conciliacao|integracoes`; locais `top=10|20`, `base=saldo_credor|a_apropriar`, `grupo`. Abas e seletores: segmentado ≥768 px, `Select` rotulado abaixo.
- **A · Visão geral**: KPIs débito apurado, crédito apurado, apropriado, saldo credor disponível, a apropriar pendente, saldo devedor e saldo líquido, cada um com delta vs. mês anterior; linhas por PA em painéis separados (movimento e estoque); tabela por PA. **B · Créditos**: barras de estágios, disponível × pendente em painéis lado a lado, % de apropriação, sem/parcial/total, restrições não somadas, evolução. **C · Fornecedores**: top 10 em barras (top 20 só tabela), participação, concentração, comparativo, evolução do escolhido, aging e matriz fornecedor × PA. **D · Débitos**: apurado, extinto, suspenso e saldo devedor; pagamentos em bloco à parte; comparativo mensal; composição. **E · Conciliação**: selo Demonstração; fora da demonstração "Sem SAP". **F · Integrações**: `ApisSection`.
- Drill por `buildRelSearch` + `selectIndicatorState`, `grupoDocsState`, `faixaDocsState`, `estagioDocsState` (nunca URL à mão), em botões (teclado). Todo gráfico com tabela alternativa (`<details>`) e valor exato em texto; uma série por gráfico em `--chart-1`; comparações em painéis lado a lado; sem barra empilhada; `React.lazy`; sem animação; geometria em `bigint`.
- Larguras: 390 (1 coluna, cartões e `<dl>`, matriz = um cartão por fornecedor, alvos ≥44 px), 768 (KPIs em 2 colunas), 1366×768 e 1440×900 (KPIs em 4, linhas em 2 colunas, ranking em largura total, rolagem só na região, primeira coluna fixa), 1920×1080 dentro de `max-w-[1480px]`.
- Estados por bloco: carregando, vazio, erro com `correlationId`, `NoCompanyState`, histórico pendente, cobertura incompleta, "Sem dados no PA" (lacuna, nunca zero), "Sem SAP".

## Fatias

| Fatia | Conteúdo | Estado |
| --- | --- | --- |
| F1 | Rota `serie`, rota/menu/filtros, abas A e D | implementada |
| F2 | Rota `fornecedores`, filtro `estagioApropriacao`, abas B e C | implementada |
| F3 | Rota `conciliacao`, abas E e F, smoke e navegador | implementada |

## Critérios de aceite

- [x] SPEC e DESIGN.md (§3, §4, §10) registrados antes do código; EVOLUCAO corrige a 06A.
- [x] Cada KPI da série = `valorComposicao`/indicador de `/documentos` com o mesmo indicador, em `eav` e `tipado`; saldo líquido do cenário 05H = 443,00.
- [x] Ausência ≠ 0 (PA sem lote e campo não informado = `null`); base zero → percentual `null`; anterior ausente → `paAnterior = null` e deltas `null`; documento em conflito fora.
- [x] Fornecedores: Σ ranking + outros = total; concentração; célula da matriz e do aging = total do drill em `/documentos`; vínculos lidos uma vez para todos os PAs.
- [x] Estágio da apropriação: contagens = `/documentos?estagioApropriacao=…` (total); 422 fora de Créditos.
- [x] Conciliação: contagens = `/resumo` (visão conciliação); % conciliado pela regra; ambiente real = `SEM_SAP`.
- [x] 401 sem sessão; 404 sem vínculo e raiz alheia; 422 sem eco; 503 sem total parcial; log sem dados; `test_acesso_empresa` (tabela = rotas, matriz A×B nas três rotas novas).
- [x] Regressão: resumo, fornecedores, posição e exportação inalterados.
- [x] Web: URL (aba, janela, ambiente, matriz, PA, top, base, grupo), drill por funções de estado, schemas estritos, sem `Number(`/`parseFloat` em valor.
- [x] Validação: `verify`, `check_design`, pytest, testes e build web, gates `qualidade` e `seguranca`, `smoke_relatorios` eav e tipado estendido, Chromium headless em 390/768/1366×768/1440×900/1920×1080 com drill e Voltar em cada aba.

## Decisões de implementação e desvios do plano

- **Fatias.** As três rotas foram feitas juntas no FastAPI (um módulo puro, `relatorios_dashboard.py`) e as abas em seguida; a validação (gates, smoke, navegador) foi feita uma vez sobre o conjunto, não por fatia.
- **`NAO_INFORMADO`** também é valor do filtro `estagioApropriacao` (o plano listava SEM|PARCIAL|TOTAL), para que a contagem "não informado" tenha drill.
- **Contrato aditivo:** `comparacao.paAnteriorCalendario` (o mês mesmo quando `paAnterior = null`), `contexto.cortes` e `contexto.cobertura` por PA, `porFornecedorTotal`, `aging.dataBase/referencia`, `motivo = "SEM_DADOS_NO_PA"` na conciliação quando o PA não tem lote.
- **Percentual da comparação** sobre `|anterior|` (saldo líquido pode ser negativo).
- **Ranking:** só grupos com valor > 0; os de valor zero entram em "outros" (Σ fecha).
- **Conciliação por fornecedor:** drill por `parceiro` (CNPJ completo) na visão Conciliação com operação entrada; "Não identificado" fica sem drill (não há CNPJ para filtrar).
- **Integrações** reutiliza `ApisSection`, que traz o seu próprio seletor de matriz; não tem drill para documentos.
- **Navegador:** o MCP `chrome-devtools` não abriu (Chrome estável ausente); a inspeção usou o Chromium headless do Playwright por CDP com script fora do repositório, sessão sintética aberta pela API (credencial não digitada na página) e sem avaliação de script na página.
- **Vermelho antes:** Python, coleta de `test_relatorios_dashboard_05m.py` sem `cbs.relatorios_dashboard`; web, `dashboards-05m.test.ts` sem `lib/dashboards.ts`.

## Evidência (2026-12-18)

- pytest 1895 (11 novos em `test_relatorios_dashboard_05m.py`; `test_acesso_empresa` com as três rotas na tabela e na matriz A×B); web 295 e build; persistência 405 (gate); `verify.py`, `check_design.py`, `gate qualidade` e `gate seguranca` aprovados.
- Smoke `smoke_relatorios` estendido (`verificar_05m`) em `cbs-smoke-05m` (porta 18097), recriado do zero por leitura e derrubado com `down -v`: `tipado` e `eav` aprovados, com regressão das visões anteriores (05H, 04E 443,00, 05K, 05L, 06A). Latência das rotas pela borda nginx, janela 12: tipado série 109 ms, fornecedores 111 ms, conciliação 109 ms; eav 74/87/86 ms.
- Navegador (Chromium headless por CDP, loopback e dados sintéticos): 6 abas × 390, 768, 1366×768, 1440×900 e 1920×1080 = 30 combinações sem rolagem horizontal da página, console sem erro ou aviso, 0 requisições fora da origem, `/api` sem erro e nenhum botão, link, combobox, região, tabela ou imagem sem nome acessível; em cada aba com drill (5 de 6): clique no primeiro drill → `/relatorios` filtrado → Detalhes → "Histórico na Receita" → Voltar duas vezes restaura a URL exata do dashboard. Um ciclo de correção: ranking em cartões em 390 (a tabela rolava na região), lista duplicada sob as barras do ranking removida, concentração com título próprio, conciliação sem caixa dentro de caixa.
- **Não verificado:** estados de erro, histórico pendente e "Sem SAP" no navegador (cobertos por testes de API e schema); ambiente real com vínculo e dados; `forced-colors`, zoom 200% e leitor de tela; `test:db` (sem mudança na persistência).

## Recuperação

Sem migration nem rota interna: reverter o commit remove as três rotas públicas, o filtro, a rota web e o item de menu; os relatórios não dependem deles.
