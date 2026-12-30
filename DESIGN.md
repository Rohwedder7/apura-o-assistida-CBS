# DESIGN.md · Mesa de conferência (Apuração Assistida CBS)

Referência visual central para agentes e pessoas. Descreve o que existe em `apps/web` e, desde a **revisão 05F** (redesenho do shell e das superfícies, decidido pelo usuário e registrado em [FIGMA.md](docs/research/FIGMA.md)), também os tokens dessa revisão já definidos em `index.css` antes de todos os componentes os consumirem. Está subordinada a [AGENTS.md](AGENTS.md), às [specs](docs/specs/README.md) e às regras de segurança. Em conflito, vencem nesta ordem: regras do projeto → este arquivo → skills externas → referências externas. Desde a **revisão 05G** ([SPEC-05G](docs/specs/SPEC-05G-painel-analise-conciliacoes.md)), o painel de análise de `/conciliacoes` segue o template governante descrito em §9, e a navegação lateral expande por hover ou foco.

Fonte de verdade dos valores: [index.css](apps/web/src/index.css). A tabela de tokens abaixo é verificada contra ele por `python3 harness/check_design.py` (parte do preflight). Mudou um token? Altere o CSS e este arquivo juntos.

## 1. Princípios

- **Produto fiscal operacional, não site de campanha.** Densidade, leitura de tabela e contexto fiscal sempre visível (RF-01). Histórico da decisão em [FIGMA.md](docs/research/FIGMA.md).
- **Superfícies claras e filetes**: Folha sobre Mesa, separadas por Régua. Sem gradiente, sem fonte externa, sem eyebrow; sombra só `--elevation` e, no painel de análise (05G), `--analise-sombra`.
- **Nunca só cor.** Situação = ícone + palavra + filete de 4 px; no painel de análise, bolinha (cheia ou em anel) + palavra.
- **Honestidade de dados.** Fixture sintético é marcado como *Demonstração* por selo sólido com ícone e texto, sem borda tracejada. Capacidade não construída é rotulada, nunca simulada.
- **Valores exatos.** Dinheiro é string decimal exibida sem arredondar na tabela, tooltip e exportação; gráfico é só visual.

## 2. Tokens

### Cor (`:root` de `index.css`)

| Token | Valor | Uso |
| --- | --- | --- |
| `--tinta` | `#151d26` | Texto (17,00:1 sobre Folha) |
| `--mesa` | `#eef2f6` | Fundo da página, sidebar, skeleton |
| `--folha` | `#ffffff` | Superfície de dados (cards, painéis, tabela) |
| `--regua` | `#d3dce6` | Filete decorativo (1,39:1: nunca único indicador) |
| `--regua-forte` | `#b9c5d2` | Filete de ênfase, borda de selo neutro |
| `--input` | `#7d8fa3` | Borda de controle (3,32:1, WCAG 1.4.11) |
| `--background` | `#ffffff` | Nome semântico shadcn = Folha |
| `--foreground` | `#151d26` | Nome semântico shadcn = Tinta |
| `--primary` | `#3e6ae0` | Fundo do botão primário, azul de ação (05F); branco sobre ele 4,83:1. Só preenchimento de ação primária: não é cor de texto (4,30:1 sobre Mesa) |
| `--primary-foreground` | `#ffffff` | Texto sobre primário |
| `--muted` | `#eef2f6` | Nome semântico shadcn = Mesa |
| `--muted-foreground` | `#506176` | Texto secundário (6,34:1 sobre Folha) |
| `--primary-hover` | `#375ec7` | Hover do botão primário (branco 5,85:1) |
| `--brand` | `#2167a6` | Link, foco, seleção (5,91:1) |
| `--ring` | `#2167a6` | Anel de foco |
| `--accent` | `#e8f2fb` | Fundo de informação |
| `--accent-foreground` | `#234d70` | Texto sobre accent |
| `--selected` | `#dde9f5` | Linha/item selecionado |
| `--destructive` | `#a32b2b` | Erro, ação destrutiva |
| `--destructive-soft` | `#fdeeee` | Fundo de erro |
| `--destructive-hover` | `#8a2323` | Hover do botão destrutivo (branco 8,95:1) |
| `--success` | `#165c42` | Texto de sucesso |
| `--success-soft` | `#e2f4ec` | Fundo de sucesso |
| `--warning` | `#754611` | Texto de alerta |
| `--warning-soft` | `#fff1d9` | Fundo de alerta |
| `--signal-ok` | `#1f7a55` | Filete e barra: conciliado |
| `--signal-warn` | `#b7791f` | Filete e barra: divergente |
| `--signal-bad` | `#c03a3a` | Filete e barra: só Receita / só SAP |
| `--signal-neutral` | `#7a8899` | Filete e barra: cobertura pendente |
| `--chart-1` | `#2167a6` | Série única de gráfico |
| `--folha-2` | `#f5f7fa` | Superfície secundária |
| `--tinta-2` | `#34465c` | Texto de selo neutro/demo e borda do selo de Demonstração (9,65:1 sobre Folha) |

Cor nova só com contraste medido (texto ≥4,5:1; gráfico e borda de controle ≥3:1) e registro aqui e em `index.css`. Dívida conhecida (hex literal em componentes, declarada na S4): `brand.tsx` (SVG da marca: `#151d26`, `#fff` e `#7fb3e0`; não altere sem decisão de identidade) e `chart.tsx` (`#ccc`/`#fff` são seletores de atributo que neutralizam os traços padrão do Recharts, não cores aplicadas). Fora desses dois arquivos não há hex em `.tsx` (verificado por `apps/web/test/estados-s4.test.ts`); use tokens.

### Painel de análise (05G, só `[data-painel="analise"]`)

Valem apenas dentro do painel de análise de `/conciliacoes`; sidebar, topbar, drawer, marca e demais rotas não os usam. O painel redefine `--primary`, `--primary-hover`, `--tinta`, `--foreground`, `--muted-foreground` e `--regua` com estes valores.

| Token | Valor | Uso |
| --- | --- | --- |
| `--analise-primary` | `#006aff` | Ação primária, totais da ponte, seleção; branco sobre ele 4,66:1. Como texto: 4,66:1 em Folha e 4,58:1 no card de resumo; nunca sobre o fundo da coluna (4,34:1) |
| `--analise-primary-hover` | `#005ad9` | Hover da ação primária (branco 6,06:1) |
| `--analise-tinta` | `#1a1919` | Texto (17,54:1 em Folha; 16,35:1 na coluna; 17,25:1 no card) |
| `--analise-texto-2` | `#656575` | Texto secundário e placeholder (5,72:1 em Folha; 5,33:1 na coluna; 5,62:1 no card; 4,64:1 em `--selected`) |
| `--analise-resumo-bg` | `#f8f7f1` | Fundo da coluna de resumo |
| `--analise-resumo-card` | `#fdfdfd` | Fundo dos cards de resumo |
| `--analise-divisor` | `rgb(163 163 163 / .25)` | Divisor sólido decorativo de 1 px; nunca único indicador |
| `--analise-sombra` | `0 8px 24px rgb(69 69 80 / .10)` | Utilitário `shadow-card`: cards sem borda e busca do painel; zerado em `@media print`; em `forced-colors` o card ganha borda |

Do template não são adotados: `#a3a3a3` como texto, `#dedede` como borda de controle (reprova 3:1), verde `#52c93f` e vermelho `#ff2727` (os sinais continuam `--signal-*`) e a fonte Inter (Geist permanece).

### Forma e espaço

| Token | Valor | Uso |
| --- | --- | --- |
| `--radius-surface` | `12px` | Cards, painéis, estados, diálogos |
| `--radius-control` | `8px` | Botões, campos |
| `--radius-pill` | `9999px` | Contador, seletor segmentado e item de navegação expandido (pílula) |
| `--radius-chip` | `4px` | Selos e chips |
| `--radius-hair` | `2px` | Skeleton, filete |
| `--gutter` | `1rem` (`1.25rem` ≥640 px) | Recuo único de painel: cabeçalho, corpo, filtros, células, estados |
| `--topbar-h` | `56px` | Barra superior fixa |
| `--contextbar-h` | `0px`, medido em runtime | Altura real da barra de contexto fixa (≥1024 px) |
| `--rail-w` | `72px` | Largura da navegação recolhida (S1, 05G) |
| `--elevation` | `0 1px 3px rgb(21 29 38 / .08)` | Elevação única (05F), utilitário `shadow-elev` (alias `--shadow-elev` no `@theme`); zerada em `@media print` |

Um raio por papel; não misture. Sombra de elevação `--elevation` (`shadow-elev`): nunca empilhada nem colorida, e apenas na topbar, em `<dialog>` e no drawer, além da navegação lateral enquanto expandida sobre o conteúdo; nunca em linha, célula, trilho recolhido, tooltip ou círculo de paginação. A única outra sombra é `shadow-card`, exclusiva do painel de análise; `Card` e `Panel` continuam sem sombra. No painel de análise os raios reutilizam os tokens: card e campo `rounded-control` (8 px), botão e selo `rounded-chip` (4 px), busca `rounded-surface` (12 px).

### Tipografia

- **Geist Variable** (local, `@fontsource-variable/geist`) para todo texto. `--font-mono` (pilha do sistema) **só** para identificadores: chave de acesso, CNPJ, hash, `correlationId`.
- Corpo 14 px. `h1` 20 px (24 px ≥md), peso 600, tracking `-0.02em`. `h2` de painel 16 px, peso 600. Apoio 13 px (`text-[13px]`) e 12 px (selos, dicas).
- Números em coluna e KPI usam `.tabular` (`tnum`). Medida de texto corrido ≤70ch (descrição de página ≤100ch).
- Hierarquia: título de página → painel → rótulo/valor. Não crie níveis além disso sem necessidade.
- Painel de análise (05G): valor de KPI 28/40 bold (`text-[28px] leading-10 font-bold`); título da coluna 20/30 medium; título de card de resumo 18/24 medium; título de card 16/24 semibold; células 16 px em ≥1360 (14 px abaixo; em 1280 a tabela com 16 px não cabe na região e cortava "Detalhes"); apoio 14 px; selo 12/16.

## 3. Layout e grid

- `AppShell`: em ≥1024 px, grade fixa `lg:grid-cols-[var(--rail-w)_minmax(0,1fr)]`, topbar de 56 px, barra de contexto (ambiente, raiz, PA, métrica, corte, cobertura) nas rotas fiscais e `<main id="conteudo">` com `max-w-[1480px]`, recuo `px-4 md:px-6 xl:px-8`.
- Navegação lateral retrátil (05G): só ≥1024 px, clara (Mesa com filete). Recolhida por padrão no trilho `--rail-w`; expande para 248 px **sobre** o conteúdo, sem deslocar layout, com `shadow-elev`, enquanto o ponteiro de mouse/caneta está sobre ela (hover; abre após 120 ms, fecha 250 ms depois de sair) ou há foco de teclado (`:focus-visible`) dentro dela. Esc recolhe sem mover ponteiro nem foco e ela permanece recolhida até nova entrada do ponteiro ou do foco (WCAG 1.4.13). Toque não expande: o ícone navega. Os itens têm a mesma posição vertical e o mesmo x de ícone nos dois estados, alvo ≥44 px e nome acessível permanente (`sr-only` quando recolhidos). Não há botão de alternar, preferência salva nem dica flutuante.
- `/conciliacoes` (05G): o `<main>` é de borda a borda e a barra de contexto não aparece; RF-01 é atendido pela faixa com ambiente, raiz, PA e corte ao lado da busca, visível em todas as larguras (fixa com filete inferior em ≥1024 px), e pelo card "Contexto e filtros" (PA, métrica e cobertura). Em ≥1280 px, coluna de resumo de 344 px (recuo 32×28 px, gap 16 px) + área principal (recuo 28 px, gap 20 px); abaixo disso empilha, resumo primeiro (3 colunas em ≥1024, 2 em ≥768, 1 abaixo). O detalhe do documento vira coluna lateral de 360 px só em ≥1720 px; abaixo disso fica acima da lista, para a tabela caber sem rolagem horizontal. Na ponte, gráfico e lista ficam lado a lado só em ≥1360 px; abaixo, o gráfico ocupa a largura toda e a lista vem embaixo.
- `/relatorios` (05H, refeita na **05J**): sem a barra de contexto superior. Ordem: cabeçalho (`h1` + selo do ambiente + ação "Exportar" + descrição de uma linha) → seletor de ambiente (só com mais de um) e seletor segmentado de visões Créditos | Débitos | Saldo | Conciliação (`rounded-pill`, `aria-current="page"`; quebra linha em 390 px) → barra de filtros [Matriz][PA][Situação][Parceiro][Chave][Mais filtros (n)][Aplicar][Limpar] (aplicar por botão) → chips removíveis dos filtros aplicados → faixa de contexto compacta (ambiente, matriz, PA, corte, cobertura, aprovação fiscal e o botão "Detalhes da cobertura", que abre o drawer com procedência, lote/sha por feed e a cobertura real do banco; uma linha em 1440 px, até duas em 1280/1366; `lg:sticky lg:top-14`, altura em `--contextbar-h`) → quatro indicadores principais clicáveis (`aria-pressed`) + "Todos os indicadores" (`<details>` com a grade completa e a fórmula) → linha "n documentos" + Colunas + tamanho 10 | 25 | 50 | 100 (padrão 25, na URL) → tabela → paginação → "Outros relatórios" em `<details>` (sem entrada que aponte para a própria página). **Tabela a partir de 1280 px (`xl`)**, substituindo o limite de 1440: só a região da tabela rola, com altura `max(20rem, 100dvh − topbar − contexto − 7rem)`; cabeçalho e rodapé de totais fixos (`sticky`), colunas Situação e Documento fixas à esquerda, fundo opaco, `border-separate` (o filete da célula fixa acompanha a rolagem); sem rolagem horizontal da página; as colunas padrão cabem em 1280 (medido 05J: 1127 px na região de 1127 em Créditos; Conciliação sem Parceiro por padrão). **O detalhe do documento é um drawer** (não mais um painel acima da lista). 768–1279 px: filtros em 2 colunas, indicadores em 2, cartões `sm:grid-cols-2`, ordenação por dois `Select` (campo e direção), totais em `<dl>`, drawer `min(720px, 100vw)`. 390 px: Matriz e PA visíveis e o resto em "Filtros (n)", contexto em `<details>` cujo resumo sempre mostra ambiente, PA e cobertura, indicadores em 1 coluna, cartões, drawer em tela cheia, alvos ≥44 px. Nenhum token, raio, sombra, fonte ou gráfico novo; valores exatos em texto.
- `/relatorios` · visão Créditos com seções (**05K**): `secao=` na URL só em `visao=creditos` (Documentos | Disponíveis | Pendentes | Restrições | Por fornecedor | Por idade | Evolução; inválida = Documentos). Ordem: visões → **Seção** (seletor segmentado com quebra em ≥768 px; `Select` rotulado "Seção" abaixo disso) → filtros → chips → contexto → indicadores → conteúdo da seção. Disponíveis, Pendentes e Restrições são a lista de documentos com o indicador da seção (saldo credor, a apropriar ou uma restrição por vez, escolhida num segmentado próprio com a nota "não somadas entre si") e só valores positivos. **Por fornecedor**: ≥1280 px tabela de grupos (só a região rola, coluna Fornecedor/CNPJ fixa à esquerda, cabeçalho e rodapé de totais fixos, ordenação no cabeçalho); 768–1279 px cartões em 2 colunas com ordenação por dois `Select`; 390 px cartões em 1 coluna (CNPJ em mono, origem, a apropriar, saldo credor, % de apropriação) e `Pager`. **Por idade**: duas tabelas (saldo credor e a apropriar) lado a lado em ≥1280 px, empilhadas em 768 px e, em 390 px, uma faixa por linha com as bases empilhadas. **Evolução**: tabela em ≥1280 px e cartões por PA abaixo, sem total entre PAs. Clicar num grupo ou numa faixa abre a lista de documentos filtrada (nova entrada de histórico; Voltar restaura) com chip removível. Estados: carregando, vazio, erro, restrito, selo "Fontes divergentes" (ícone `TriangleAlert` + palavra), aviso de histórico de recolhimentos pendente, cobertura incompleta e "Não informado". Alvos ≥44 px em ponteiro grosso. Sem gráfico, motion, token, raio ou fonte novos.
- `/relatorios` · Caixa, APIs, Composição e histórico (**05L**): as visões passam a ser Créditos | Débitos | Saldo | Conciliação | **Caixa** | **APIs** (`visao=caixa|apis` na URL); em 390 px a visão e a seção/perspectiva viram `Select` rotulados ("Visão", "Seção", "Perspectiva"), em ≥768 px seletor segmentado com quebra. **Caixa** tem a perspectiva Pagamentos | Recolhimentos (`perspectiva=`, nunca somadas entre si nem com o débito extinto) e uma barra própria [Matriz][PA][Base de data][De][Até][Tipo][DARF][Chave][Aplicar] (aplicar por botão; `base=pa|arrecadacao|vencimento`, intervalo ≤ 12 meses); os filtros de documentos, os chips, os indicadores e a faixa de contexto do documento **não** aparecem em Caixa nem em APIs, que trazem a sua linha de contexto (ambiente, matriz, intervalo, corte, cobertura, aprovação fiscal). ≥1280 px: tabela com só a região rolando, coluna **DARF** (número em mono, tipo e sequencial) fixa e opaca à esquerda, cabeçalho e rodapé de totais (principal, multa, juros, total) fixos, ordenação no cabeçalho; 768–1279 px cartões em 2 colunas com ordenação por dois `Select`; 390 px cartões em 1 coluna (DARF mono, contraparte, vencimento, valores em `<dl>`). Linha que não fecha (principal + multa + juros ≠ total) mostra o total **informado** e o selo `Badge tone="warning"` + `TriangleAlert` + "Não fecha". **APIs**: os quatro feeds; ≥1280 px tabela de 4 linhas (Feed, Cobertura, Última consulta, Última ingestão, Lotes, Histórico pendente, Desvios), abaixo cartões empilhados (1 coluna em 390, 2 em 768); consulta ausente = "Sem consulta" (nunca 0), arquivo vazio = "0 registros (arquivo vazio)". **Débitos** ganha Documentos | **Composição** (`secao=composicao`): ≥1280 px tabela por origem e modelo com os sete campos e rodapé de totais; abaixo, cartões com `<dl>`. **Histórico do documento** é uma seção `<details>` do drawer ("Histórico na Receita"), carregada ao abrir, com as versões em lista (mais nova primeiro, selo "Vigente", arquivos reentregues agrupados e alterações "de → para"; "Não informado" ≠ 0,00). Exportar fica desabilitado em Caixa e APIs com o motivo em texto. Estados: carregando, vazio, erro, restrito, histórico pendente, "Sem consulta" e "Não informado". Sem token, raio, fonte, gráfico ou motion novos.
- `/dashboards` (**05M**, [SPEC](docs/specs/SPEC-05M-dashboards.md)): item de menu próprio "Dashboards" (ícone `LayoutDashboard`), sem a barra de contexto superior (a faixa de contexto é da própria página). Ordem: cabeçalho (`h1` + selo do ambiente + descrição de uma linha) → seletor de ambiente (só com mais de um) → barra de filtros globais [Matriz][PA][Janela 6 \| 12 meses] (aplicam ao mudar; tudo na URL: `ambiente`, `raiz`, `pa`, `janela`, `aba`) → abas Visão geral | Créditos | Fornecedores | Débitos | Conciliação | Integrações (seletor segmentado `rounded-pill` com quebra em ≥768 px; `Select` rotulado "Aba" abaixo) → faixa de contexto (ambiente, matriz, PA, janela, corte, cobertura, aprovação fiscal) → blocos da aba. Filtros locais (`top=10|20`, `base=saldo_credor|a_apropriar`, `grupo`) ficam no bloco que afetam e também vão à URL. **KPIs**: `<dl>` em cartões (1 coluna em 390, 2 em ≥768, 4 em ≥1280), valor exato em texto (`.tabular`), rótulo e delta contra o mês anterior em texto com ícone (`ArrowUp`/`ArrowDown`/`Minus` + "a mais"/"a menos"/"sem variação"), **sem cor de bom/ruim**; ausência = "Sem dados no PA" ou "Não informado", nunca 0. **Gráficos**: uma série por gráfico em `--chart-1`, barras horizontais (estágios, ranking top 10) ou linha por PA (série mensal), carregados por `React.lazy`, geometria inteira 0..10000 em `bigint`, sem animação, sem tooltip como único lugar de informação, sem barra empilhada e sem duas séries no mesmo eixo: comparações (disponível × pendente, movimento × estoque, débito × crédito) ficam em painéis lado a lado (`lg:grid-cols-2`, empilhados abaixo). Cada gráfico tem `role="img"` com resumo, os valores exatos em lista ou legenda e a tabela alternativa em `<details>` ("Ver tabela"). PA sem lote é lacuna na linha (sem ponto) e "Sem dados no PA" na tabela. **Drill**: todo indicador, barra, célula de matriz e faixa de aging tem um botão (`outline`/`ghost`, `sm`, ≥44 px em ponteiro grosso) que abre `/relatorios` já filtrado, com nome acessível que cita o indicador, o fornecedor ou a faixa; Voltar restaura a aba e os filtros. **Matriz fornecedor × PA** e **aging**: ≥1280 px tabela densa da 05K (só a região rola, coluna Fornecedor fixa e opaca, cabeçalho fixo); 768–1279 px a mesma tabela com rolagem só na região; 390 px um cartão por fornecedor com `<dl>` por PA ou faixa. Ranking: largura total em ≥1280; top 20 só em tabela. Conciliação leva o selo `DemoBadge`; fora da demonstração mostra "Sem SAP" (estado vazio com o motivo), nunca zeros. Integrações reutiliza `ApisSection`. Estados por bloco: carregando, vazio, erro com protocolo, `NoCompanyState`, histórico pendente, cobertura incompleta (`Alert tone="warning"`), "Sem dados no PA" e "Sem SAP". O que fica fora (SAP real, saldo exigível, liberado, cobertura por competência, rejeitados, DARF, exportação do dashboard) é dito em texto no rodapé da página. Em 1920×1080 o conteúdo fica dentro de `max-w-[1480px]`. Nenhum token, cor, raio, sombra, fonte ou motion novos.
- `/importacoes` (**03C · F1, F3 e F4**, [SPEC](docs/specs/SPEC-03C-importacao-sap-modelo.md)): item de menu próprio "Importação SAP" (ícone `FileSpreadsheet`, depois de Sincronização), sem barra nem faixa de contexto (o escopo é a empresa escolhida no envio). Uma coluna: `PageHeader` → `Alert tone="warning"` (só dados fictícios) → painel "Arquivo modelo" com a ação primária "Baixar modelo" e, abaixo do botão, o resultado (`Alert` de sucesso em região viva ou `ErrorState` com "Tentar novamente") → painel "Enviar arquivo preenchido" (`Select` com uma opção por raiz: código, nome e raiz; campo de arquivo; "Enviar arquivo") → com `raiz` e `importacao` na URL, a prévia → painel "Colunas da aba NFe" em `<dl>` com filetes (nome em coluna de 12rem em ≥640 px, empilhado abaixo) → painel "Regras do arquivo" em lista. Nomes e ordem das colunas iguais aos do arquivo. Com várias empresas nenhuma vem escolhida; vínculo de Leitura ou empresa sem código troca o campo de arquivo pelo motivo em `Alert` (com link para Empresas). Prévia: painel com `Badge` da situação (Processando, Validado, Bloqueado, Falhou; ícone + palavra), desfecho em `Alert` e contagens em `<dl>` (2 colunas, 4 em ≥768 px) → "Erros para corrigir" (local em 24rem e mensagem em ≥768 px, empilhados abaixo; paginação por cursor com "Erros a a b de N") → "Totais por período e operação" (uma linha por operação, sem rodapé: Saída e Entrada nunca são somadas) → "Confirmar o lote" (só com arquivo validado: períodos, `Select` do modo e das filiais sem opção marcada, efeito de cada modo em lista visível antes da escolha, "Complementar" desabilitado com o motivo em texto; `ConfirmRootDialog` quando substitui período já gravado; erro com a ação que o resolve) ou, depois de gravado, "Lote gravado" (`Alert` de sucesso, `<dl>` e aviso de que ainda não concilia; foco no título logo após confirmar) → "Amostra das notas" (tabela em ≥768 px, cartões abaixo). Depois do envio o foco vai ao título da prévia; ao recarregar, não.
- `/configuracoes/empresas` (**03C · F2**): coluna "Código SAP" na tabela (código em `.tabular` peso 500 ou "Não cadastrado") com botão `outline` `sm` "Cadastrar"/"Alterar" por linha, que abre o `Modal` com os CNPJs da raiz, um `Field` e "Salvar código". O texto diz que vale para a matriz e as filiais. Erro de formato ou código em uso fica no campo e o foco volta a ele. Sem permissão não há botão e o motivo aparece em texto (na linha para vínculo de Leitura, no aviso da página para Operador).
- <1024 px: menu em `<dialog>` modal nativo (foco preso, Esc fecha, foco volta ao botão), sempre expandido.
- `scroll-padding-top` já considera topbar e barra de contexto (WCAG 2.4.11). Não crie cabeçalho fixo que o contrarie.
- Entrada (`/login`, `/registro`, S5): `AuthLayout` fora do `AppShell`, `min-h-dvh`; em ≥1024 px duas colunas, `<aside aria-label="Sobre o produto">` em Mesa com filete `border-r border-regua` e coluna do formulário centrada (`max-w-[400px]`, recuo `p-5`/`sm:p-10`); abaixo disso só o formulário, com a marca móvel (`lg:hidden`).
- Larguras de revisão obrigatórias: **390, 768, 1440 px**. Em `/relatorios` (05J) e `/dashboards` (05M), também **1366×768, 1440×900 e 1920×1080**, além de 390 e 768.

## 4. Componentes (reutilize; não duplique)

| Necessidade | Componente | Local |
| --- | --- | --- |
| Botão (`default`, `outline`, `ghost`, `destructive`; `default`/`sm`/`lg`) | `Button`, `buttonClass` | `components/ui/button.tsx` |
| Superfície / painel com cabeçalho por filete | `Card`, `Panel` | `components/ui/card.tsx` |
| Aviso inline | `Alert` (`error`, `success`, `info`, `warning`; ícone por tom; `bodyClassName` para layout do corpo) | `components/ui/card.tsx` |
| Selo | `Badge` (`neutral`, `info`, `success`, `warning`, `danger`, `demo`) | `components/ui/card.tsx` |
| Campo, rótulo, dica, erro | `Field`, `Input`, `Select`, `Textarea`, `PasswordInput`, `Label` | `components/ui/input.tsx` |
| Tabela | `Table*` + TanStack Table (paginação/ordenação no servidor); `SELECTED_ITEM` para o item selecionado da lista de celular | `components/ui/table.tsx` |
| Paginação em círculos | `Pager`, `PageStep` (`first`/`prev`/`next`), `PageList`, `PageNumber`, `PageGap`; números por `pageItems` (`lib/pagination.ts`) | `components/ui/pagination.tsx` |
| Gráfico (rosca e ponte) | `chart.tsx` sobre Recharts, carregado sob demanda, sempre com valores em texto ao lado | `components/ui/chart.tsx`, `pages/reconciliations/` |
| Gráfico de uma série (05M: barras horizontais ou linha por PA, `--chart-1`, `React.lazy`, geometria em `bigint`, tabela alternativa em `<details>`) | `SerieChartLazy`, `SerieTabela` | `pages/dashboards/chart-lazy.tsx`, `pages/dashboards/serie-chart.tsx` |
| Indicador com comparação ao mês anterior (05M: valor exato, delta em texto com ícone, sem cor de bom/ruim, botão de drill) | `KpiCard`, `KpiGrid` | `pages/dashboards/kpi.tsx` |
| Drill para `/relatorios` (05M: botão com nome acessível; destino montado só pelas funções de estado de `lib/relatorios.ts`) | `DrillButton` | `pages/dashboards/drill.tsx` |
| Situação de conciliação | `StatusBadge`, `StatusRule`, `STATUS_STYLE` | `components/status-badge.tsx` |
| Estados | `LoadingState`, `EmptyState`, `ErrorState`, `RestrictedState`, `NotFoundState`, `NoCompanyState` (06A: "Nenhuma empresa liberada", cadeado + texto), `CapabilityNotice`, `PendingList` | `components/states.tsx` |
| Cabeçalho de página | `PageHeader` | `components/page-header.tsx` |
| Demonstração (selo sólido) | `DemoBadge` | `components/demo-mark.tsx` |
| Card do painel de análise (sombra, sem borda) | `AnalysisCard` | `pages/reconciliations/analysis-card.tsx` |
| Navegação | `shell/*` (sidebar, topbar, nav, context-bar, mobile-drawer) | `components/shell/` |
| Confirmação digitada em `<dialog>` (raiz do CNPJ ou sigla do ambiente; foco devolvido a quem abriu) | `ConfirmRootDialog`, `ConfirmTypedDialog` | `components/confirm-root-dialog.tsx` |
| Selo do ambiente ativo da Receita na topbar (só ADMIN; `Badge` com ícone e sigla) | `RfbBadge` | `components/shell/rfb-badge.tsx` |
| Evento da Receita (resultado por ícone + palavra; "HTTP 500"/"HTTP não registrado" e motivo em pt-BR) | `ResultadoEvento`, `HttpEvento`, `RESULTADO_ICON` | `components/rfb-evento.tsx` |
| Tabela densa de relatório (05J: TanStack com ordenação manual no servidor, `aria-sort`, cabeçalho/rodapé fixos, Situação e Documento fixas) | `DataTable` | `pages/reports/data-table.tsx` |
| Drawer lateral em `<dialog>` nativo (05J: `showModal()`, `shadow-elev`, Esc/botão/Voltar fecham, foco devolvido ao gatilho) | `Drawer`, `DocumentDrawer` | `pages/reports/detail-drawer.tsx` |
| Chips removíveis dos filtros aplicados (05J) | `FilterChips` | `pages/reports/filter-chips.tsx` |
| Contagens por situação que filtram a execução aberta (05B: chip de `StatusFilter`, só situações com quantidade, somas em texto; "Não somado" fora da ponte, "Não informado" sem valor) | `FiltroSituacao` | `pages/runs/filtro-situacao.tsx` |
| Diálogo de colunas (05J: mostrar/ocultar, subir/descer por botão, "Restaurar padrão") | `ColumnSettings` | `pages/reports/column-settings.tsx` |
| Acesso por empresa do usuário (06A: `<dialog>` nativo via `Modal`, uma linha por raiz com `Select` Sem acesso/Leitura/Operação, salva só o que mudou) | `AccessDialog` | `pages/settings/access-dialog.tsx` |
| Visão Caixa (05L: perspectiva Pagamentos/Recolhimentos, barra própria de filtros, tabela com DARF fixo ≥1280 px, cartões abaixo, selo "Não fecha") | `CaixaSection`, `NaoFechaBadge` | `pages/reports/caixa.tsx` |
| Visão APIs (05L: quatro feeds, tabela ≥1280 px e cartões abaixo; "Sem consulta") | `ApisSection` | `pages/reports/apis.tsx` |
| Composição dos débitos por origem e modelo (05L: tabela ≥1280 px, `<dl>` abaixo) | `ComposicaoSection` | `pages/reports/composicao.tsx` |
| Histórico do documento no drawer (05L: `<details>` sob demanda, versões em lista, alterações de → para) | `HistoricoDocumento` | `pages/reports/historico.tsx` |
| Seletor de visão e de seção que vira `Select` abaixo de 768 px (05L) | `VisaoPicker`, `DebitSections` | `pages/reports/credit-sections.tsx` |
| Seções da visão Créditos (05K: segmentado ≥768 px, `Select` abaixo; restrição uma por vez) | `CreditSections`, `RestricaoPicker` | `pages/reports/credit-sections.tsx` |
| Tabela de grupos por fornecedor e tabelas de faixas de idade e evolução (05K: região rolável, CNPJ fixo, rodapé de totais; cartões abaixo de 1280 px; selo "Fontes divergentes") | `FornecedoresSection`, `IdadeSection`, `EvolucaoSection`, `DivergenteBadge` | `pages/reports/creditos.tsx` |

Antes de criar um componente: procure aqui e no shadcn (`components.json`: estilo `new-york`, `baseColor` slate, Lucide). Ao adicionar um componente shadcn, **adapte-o aos tokens acima** (raio, cor, foco); nunca aceite o tema padrão do registro.

### Padrões por tipo

- **Cards e painéis**: Folha + `border-regua` + raio 12 px, recuo `gutter`; sem sombra (a elevação `shadow-elev` fica só na topbar, em `<dialog>` e no drawer). Sem caixa dentro de caixa: dentro de um painel use filete (`border-t`) ou o `variant="rule"`/`embedded`. Exceção: o painel de análise usa `AnalysisCard`.
- **Tabelas**: região rotulada e focável (`role="region"`, `tabIndex=0`) é quem rola, não a tabela. Cabeçalho rotulado, números tabulares, valores exatos, filete de situação à esquerda, ordenação/paginação no servidor. Mono só em identificadores.
- **Linha selecionada**: `data-state="selected"` no `<tr>` dá fundo `--selected` (também no hover) e filetes de 1 px `--primary` no topo e na base das células (`td`/`th`, por causa do `border-collapse`), 2 px em `forced-colors`; o identificador marcado com `data-ident` passa a peso 600. Nunca azul sólido, raio ou sombra; o filete de situação de 4 px continua. Quando a seleção é o detalhe aberto, a linha tem `aria-current="true"` (no máximo uma) e o botão Detalhe mantém `aria-pressed`; seleção que só destaca (empresa recém-cadastrada) usa só `data-state`. No celular, o `<li>` usa `SELECTED_ITEM` e o mesmo `aria-current`.
- **Paginação**: `Pager` ao pé do painel com círculos de 36 px (44 px em ponteiro grosso, `rounded-pill`), inativos com borda `--input` sobre Folha, atual preenchido `--primary` com texto branco, `aria-current="page"` e borda de 3 px em `forced-colors`. Setas com ícone Lucide `aria-hidden` e nome em `sr-only`. Com total conhecido (paginação no cliente): anterior, até 7 números (`pageItems`, escondidos <640 px), próxima e o texto visível "Página X de Y". Paginação por cursor (sem total): só Primeira/Anterior/Próxima e o `role="status"` "Grupos a a b de N"; nunca invente "Página X de Y".
- **Formulários**: `Field` liga rótulo, dica e erro por `aria-describedby`. Alvo ≥44 px em ponteiro grosso (`pointer-coarse:min-h-11`). Erro por texto e `aria-invalid`, não só borda vermelha.
- **Botões e campos** (S3):
  - *Variantes*: `default` preenchido `--primary`, texto branco (4,84:1), hover `--primary-hover` (5,85:1), uma ação primária por grupo; `outline` Folha com borda `--input` (3,32:1), hover Mesa; `ghost` sem borda, hover Tinta a 6%, para ação terciária (Dispensar, Fechar, Limpar filtros); `destructive` preenchido `--destructive` (branco 7,15:1), hover `--destructive-hover` (8,95:1), só para confirmar ação irreversível já pedida (Confirmar revogação), nunca como primeira etapa.
  - *Tamanhos*: `default` 36 px, `sm` 32 px (ação em linha, cabeçalho de painel), `lg` 40 px; todos ≥44 px de altura e de largura em ponteiro grosso (`pointer-coarse:min-h-11 pointer-coarse:min-w-11`, o que cobre o botão só com ícone). Campo `Input`/`Select` 36 px, ≥44 px em ponteiro grosso.
  - *Raio*: `rounded-control` (8 px) em botão e campo. A pílula no botão foi avaliada e recusada: `rounded-pill` fica reservada a contador, seletor segmentado, item de navegação e círculo de paginação (um raio por papel).
  - *Foco*: o global (`outline` 3 px `--ring`, offset 2 px); nunca `outline-none` nem anel por sombra. Só o item de navegação ativo troca a cor do anel (Tinta), nunca a espessura.
  - *Desabilitado*: `disabled` com `opacity` 0,55, sem ponteiro e sem hover; `aria-disabled="true"` (foco mantido, ação recusada no handler) com `opacity` 0,60 e `cursor: not-allowed`. Campo desabilitado só com `opacity` 0,55 e `cursor: not-allowed` (fundo `--folha-2` foi medido a 1,07:1 contra Folha e descartado). Nunca o único indicador de estado: o motivo aparece em texto próximo.
  - *Erro*: `aria-invalid` engrossa a borda para 2 px `--destructive` (7,15:1) com recuo esquerdo compensado (sem salto do texto) e sem sombra; o texto do erro em `Field` (`aria-describedby`) continua sendo o indicador não cromático, sem `role="alert"` por campo.
  - *Alto contraste*: em `forced-colors` todo botão ganha borda de 1 px (o preenchido não vira texto solto); a borda de 2 px do campo inválido permanece.
  - *Upload* (só em `/importacoes`): `Field` com rótulo e dica de formato/tamanho, borda sólida `--input` 1 px e raio de controle, nunca tracejada (o produto não usa borda tracejada), alvo ≥44 px em ponteiro grosso, o mesmo foco global, erro como acima e nome do arquivo escolhido em texto.
- **Selos e alertas (S4)**:
  - *Selo* (`Badge`, `StatusBadge`): `rounded-chip` (4 px), filete de 1 px, fundo suave e texto do tom; a situação de conciliação leva ícone Lucide `aria-hidden` + palavra. A pílula fica reservada a contador, seletor segmentado, navegação e paginação. Em `forced-colors` o filete vira `CanvasText` e o texto/ícone continuam: nunca só fundo.
  - *Alerta* (`Alert`): raio de superfície (12 px), filete do tom, fundo suave, sem sombra, e ícone por tom (`CircleAlert` erro, `CircleCheck` sucesso, `Info` informação, `TriangleAlert` alerta) `aria-hidden`; o texto continua dizendo o que aconteceu. `className` vai na caixa (margem); layout do conteúdo (`flex`/`grid`, botão Dispensar) vai em `bodyClassName`, no corpo ao lado do ícone. Erro com `role="alert"`, os demais `role="status"`.
  - *Estados*: protocolo de suporte do `ErrorState` em `text-tinta-2`; skeleton do `LoadingState` em `--mesa`, `GrayText` em `forced-colors` (sem hex).
  - *Sem tracejado* (05G): nenhuma borda tracejada ou pontilhada no produto, nem ícone de círculo tracejado na situação (`cobertura_pendente` usa `Clock`). O selo de Demonstração é `FlaskConical` + palavra, borda sólida `--tinta-2`, fundo Folha, peso 600.
- **Entrada (S5)** (`AuthLayout`, `login.tsx`, `register.tsx`):
  - *Tipografia*: `h1` único dentro de `<main>` em 20 px (24 px ≥md, `text-xl md:text-2xl`); a frase do aside é um `<p>` de 24 px (`text-2xl leading-8`), sem hero nem eyebrow (§8); descrição do aside `text-sm text-tinta-2`. Nenhum `text-[Npx]` além de 12/13 px.
  - *Ação e links*: botão de envio `size="lg"` com `w-full` (40 px, ≥44 px em ponteiro grosso); link de troca (`Criar o administrador`/`Entrar`) em `text-brand` sublinhado (`underline-offset-4`). Carregamento do registro com `LoadingState` (`role="status"`), como a sessão em `main.tsx`.
  - *Superfície*: sem cartão novo e sem sombra; a entrada não é painel de topo e não usa `shadow-elev`. Altura `min-h-dvh`.
  - *Sem aviso de modo local/sintético*: a tela não mostra dado (§1: capacidade não construída não é simulada).
  - *Dívida (R3)*: o botão Entrar fica `disabled` enquanto e-mail ou senha estão vazios sem texto do motivo (contraria "o motivo aparece em texto próximo"); mudar isso altera o fluxo e fica para fatia própria.
- **Painel de análise (05G, `/conciliacoes`)**: resumo (cards "Receita" e "SAP" com título curto em uma linha e selo "Débito apurado", repetido em `sr-only` no título; o SAP traz a diferença SAP − Receita em texto com sinal e ícone, sem cor de bom/ruim; "Sem par" mostra "Não verificado", nunca 0, com cobertura incompleta ou pendente; card "Por situação" com rosca de 146 px, conciliados no centro e legenda com contagens), busca de 48 px sem borda com `shadow-card` (WCAG 1.4.11: a busca não depende de borda para ser identificada, porque placeholder e lupa em `--analise-texto-2` têm 5,72:1 sobre Folha, o foco global tem 3 px e em `forced-colors` a borda volta), card "Contexto e filtros" (PA, métrica e cobertura somente leitura sem aparência de seletor, na mesma linha da ação primária "Ver cobertura real" em ≥1024 px; chips de situação abaixo; chip pressionado com borda de 3 px em `forced-colors`), card "Documentos" (Nº, chave em chip, situação, Receita, SAP, diferença, botão primário "Detalhes" por linha, linhas de 56 px) e card "Ponte Receita → SAP" (cascata + lista com os valores exatos; fecha em centavos ou `Alert` de erro logo abaixo do cabeçalho, antes do gráfico; sem documentos, só a lista). Nenhum traço tracejado ou pontilhado (ícone, borda ou `strokeDasharray`). Sem comparação temporal, percentual, série histórica ou controle sem efeito. Aqui "uma ação primária por grupo" admite um "Detalhes" por linha.
- **Relatórios (05J)**:
  - *Tabela densa*: `DataTable` com `border-separate border-spacing-0` (filete por célula, `border-b border-regua`), linhas de 44 px, cabeçalho `sticky top-0` em `--folha-2` e rodapé de totais `sticky bottom-0` em `--folha-2` com filete `--regua-forte`; Situação e Documento `sticky left` com fundo opaco (Folha, `--selected` na linha selecionada) e filete direito na última fixa. Cabeçalho ordenável é um `<button>` com ícone Lucide `aria-hidden` (ArrowUp/ArrowDown/ArrowUpDown) e `aria-sort` no `<th>`; ordenar volta à página 1. Rodapé = indicador (mesma função no servidor); entrada e saída em linhas separadas, nunca somadas; "Não informado" quando nenhum documento tem valor.
  - *Chips*: `rounded-chip`, borda `--input`, Folha, texto Tinta, botão de remover com `X` e nome acessível "Remover filtro …"; nunca só cor.
  - *Diálogo de colunas*: `<dialog>` nativo com `shadow-elev`, lista com caixa de seleção por coluna e botões Subir/Descer (sem arrastar); Situação e Documento não se ocultam; "Restaurar padrão" em `ghost`.
  - *Drawer*: `<dialog>` nativo à direita, `shadow-elev`, `rounded-surface` só no lado de dentro, largura `min(720px, 100vw)` (tela cheia em 390 px), cabeçalho fixo com título focável e "Fechar"; abre com `translate-x` ≤200 ms só quando aberto por ponteiro (`motion-reduce:` sem transição; por teclado é instantâneo); fecha sem animação.
- **Grupos e faixas (05K)**: mesma tabela densa da 05J (`border-separate`, cabeçalho e rodapé `sticky` em `--folha-2`, linhas de 44 px, números tabulares) com a coluna Fornecedor fixa e opaca; grupo sem identificação = "Não identificado" com o motivo em texto; % com 2 casas e "Não informado" quando o denominador é zero. Cada linha tem um botão "Ver documentos" (`outline`, `sm`) com nome acessível que cita o grupo ou a faixa. Selo `Badge tone="warning"` + `TriangleAlert` + "Fontes divergentes" quando o grupo tem documentos com fontes em desacordo. Faixa sem documento mostra "—" com texto `sr-only` "sem documentos". Nada de barra, gráfico ou cor como único indicador.
- **Modais e menus**: `<dialog>` nativo com `showModal()`, `aria-label`, foco inicial no fechar, Esc, clique no backdrop e retorno do foco. Sem biblioteca de portal nova sem decisão.
- **Navegação**: itens da sidebar por perfil (RBAC); rota atual com `aria-current="page"` em pílula (`rounded-pill`; no trilho recolhido, `rounded-control` para não virar círculo) `--primary` com texto branco, hover `--primary-hover` e anel de foco Tinta no item ativo; inativos em `text-tinta-2`, hover Folha; link "Ir para o conteúdo". Item restrito mostra `RestrictedState`; o servidor também recusa.

## 5. Estados (todo dado assíncrono precisa dos quatro)

| Estado | Componente | Regra |
| --- | --- | --- |
| Carregando | `LoadingState` | `role="status"`, texto `sr-only`, skeleton `animate-pulse` (desligado por reduced-motion), `GrayText` em `forced-colors` |
| Vazio | `EmptyState` | Distinga "sem documentos/demonstração" de "filtro sem resultado"; ofereça ação |
| Erro | `ErrorState` | `role="alert"`, mensagem da API, **protocolo `correlationId`**, "Tentar novamente" |
| Sucesso | `Alert tone="success"` | `role="status"`; sem toast que desapareça sozinho |
| Parcial/atrasado | `StatusBadge cobertura_pendente`, `CapabilityNotice` | Ausência nunca vira divergência com cobertura pendente (N11) |
| Restrito / 404 | `RestrictedState`, `NotFoundState` | Texto claro e caminho de saída |
| Navegação lateral | `Sidebar` + `lib/nav-hover.ts` | Recolhida por padrão; expandida por hover ou foco de teclado; dispensada por Esc; nada é salvo |

## 6. Acessibilidade (mínimo inegociável)

- WCAG 2.2 AA: texto ≥4,5:1; controle e gráfico ≥3:1; foco visível (`outline: 3px solid var(--ring)`, offset 2 px) nunca encoberto.
- Teclado completo; ordem de foco = ordem visual; retorno de foco ao fechar detalhe/diálogo; mover foco para o `h2`/`main` ao trocar de rota.
- Rótulo em todo controle; landmarks com `aria-labelledby`; `lang="pt-BR"`; textos pt-BR, sem jargão do código na interface.
- Status por ícone + palavra. Tooltip nunca é o único lugar de uma informação.
- Zoom 200% e 320 px de largura sem perda de função.

## 7. Movimento

Movimento é utilitário, discreto e opcional.

- Permitido: `transition-colors` em hover/foco; `animate-pulse` no skeleton; rotação de 90° do chevron em `<details>`; transição de ≤200 ms em propriedades `opacity`/`transform`; revelação da navegação lateral por `clip-path` (180 ms ao abrir, 140 ms ao fechar, `cubic-bezier(0.22,1,0.36,1)`), só quando causada por ponteiro; por teclado é instantânea.
- `prefers-reduced-motion: reduce` já zera transições e animações globalmente em `index.css`; preserve isso e use `motion-reduce:` em transições novas.
- Proibido: animação de entrada de página/seção, parallax, scroll-jacking, loops decorativos, animar `width`/`height`/`top`/`left` (use `transform`), movimento em dado fiscal, easing exagerado (bounce/elastic), qualquer animação que atrase uma tarefa recorrente.
- Nova microinteração só com função (feedback, orientação, continuidade) e depois de consultar `design-motion-principles` (§ [workflow](docs/research/FRONTEND-HARNESS.md)).

## 8. Padrões permitidos e proibidos

**Permitido**: tokens deste arquivo; componentes da §4; ícones Lucide; Geist; filetes; selos; estados da §5; textos pt-BR; dados sintéticos; selo sólido de Demonstração; `shadow-card` no painel de análise.

**Proibido**:

- Gradiente, sombra fora de `--elevation` e de `--analise-sombra` (decorativa, empilhada, colorida ou em linha, célula, tooltip ou trilho recolhido), borda tracejada ou pontilhada, sidebar escura, glassmorphism, fonte externa, hero, eyebrow, cards genéricos em trio, ilustração/foto de marketing, emoji como ícone.
- Hex literal novo em componente (use token); cor como único indicador; raio fora dos cinco tokens de raio.
- Dado fiscal real, CNPJ/chave reais ou credenciais em tela, fixture, story, screenshot ou prompt. Chaves e CNPJ continuam texto; dinheiro continua string decimal ou `Decimal`.
- Chamada de rede que não seja `/api` na mesma origem; `VITE_*` com segredo; CDN, fonte ou script de terceiros em runtime.
- Importar tema, paleta ou fonte de uma skill, MCP ou referência externa (Taste, UI/UX Pro Max, 21st, Awesome Claude Design, Design.md Chrome) sem que este arquivo seja atualizado antes por decisão do Planner.
- Copiar a identidade de marca de terceiros listados em referências.

## 9. Como skills e referências externas se subordinam a este arquivo

Skills sugerem **método e checagem**; este arquivo define **aparência**. Se uma skill propuser paleta, fonte, raio, sombra, hero ou animação diferentes, descarte a proposta e mantenha este arquivo. Para mudar a identidade, o Planner registra a decisão aqui primeiro. Matriz de uso: [FRONTEND-HARNESS.md](docs/research/FRONTEND-HARNESS.md).

**Template governante por rota.** Para o painel de análise de `/conciliacoes`, a referência é [Conciliacao-Template-Design.png](docs/specs/referencias/frontend-design/Conciliacao-Template-Design.png) com a [extração](docs/specs/referencias/frontend-design/figma-extracao.md) (decisão do usuário, 07/12/2026). Vale só para esse painel: o menu escuro, o logotipo, os ícones, os avatares e os textos do arquivo não são usados. Os desvios estão na SPEC-05G; contraste, honestidade de dados e acessibilidade vencem o template.

## 10. Critérios de aceite visual (usados na revisão e no QA)

1. Só tokens e componentes desta referência (os `--analise-*` só no painel de análise); nenhum hex em `.tsx`, raio ou fonte novos.
2. 390, 768 e 1440 px sem rolagem horizontal da página, sem texto cortado e sem sobreposição com topbar/barra de contexto.
3. Os quatro estados do dado assíncrono existem e são anunciados.
4. Teclado e foco conforme §6; sem violação de axe/Lighthouse de acessibilidade acima de "menor".
5. Console do navegador sem erro novo; nenhuma requisição fora de `/api` e dos assets locais.
6. Movimento conforme §7 e reduced-motion respeitado.
7. Valores decimais exatos e identificadores em texto.
8. Linha selecionada e paginação conforme §4: sem sombra, fundo `--selected` com filetes `--primary` (2 px em `forced-colors`), no máximo um `aria-current` por lista e um `aria-current="page"` por `Pager`; círculos ≥44 px em ponteiro grosso.
9. Botões e campos conforme §4 (Botões e campos): só tokens (hover destrutivo em `--destructive-hover`), raio 8 px, foco global visível, alvo ≥44 px em ponteiro grosso, erro com texto e borda de 2 px sem salto, botão com borda em `forced-colors`.
10. Selos, alertas e estados conforme §4 (Selos e alertas): selo em `rounded-chip`, alerta com ícone `aria-hidden` e raio 12 px sem sombra, nenhuma borda tracejada ou pontilhada, skeleton visível em `forced-colors`.
11. Entrada conforme §4 (Entrada): `h1` 20/24 px, frase do aside 24 px sem hero, botão `size="lg"` `w-full`, link `text-brand`, sem cartão nem sombra, `min-h-dvh`, aside rotulado.
12. Painel de análise conforme §4 e o template governante: coluna de 344 px em ≥1280, empilhado abaixo, cards sem borda com `shadow-card`, contexto fiscal visível, valores exatos e nenhum dado inventado; demais rotas inalteradas salvo o selo sólido.
13. Navegação lateral conforme §3: hover, saída, teclado, Esc e foco após navegar verificados no navegador, sem deslocamento do conteúdo nem dos itens sob o ponteiro.
14. `/relatorios` conforme §3 e §4 (Relatórios 05J; seções, grupos e faixas da visão Créditos na 05K; Caixa, APIs, Composição e histórico na 05L, item 15): tabela a partir de 1280 px com só a região rolando, cabeçalho/rodapé e Situação/Documento fixos e opacos; rodapé igual ao indicador; drawer com Esc/Fechar/Voltar e foco devolvido; chips removíveis; diálogo de colunas por teclado; exportação bloqueada fora da demonstração com o motivo em texto; verificado em 390, 768, 1366×768, 1440×900 e 1920×1080 sem rolagem horizontal da página.
15. `/relatorios` · Caixa, APIs, Composição e histórico (05L) conforme §3 e §4: em Caixa e APIs não aparecem filtros, chips, indicadores nem faixa de contexto de documentos; Caixa sem soma entre perspectivas, total informado e selo "Não fecha" com ícone e palavra, DARF em mono e fixo na tabela ≥1280 px com cabeçalho e rodapé fixos; APIs com os quatro feeds e "Sem consulta" (nunca 0); Composição com "Não informado" quando nenhum registro informa o campo; histórico no drawer com Voltar/Esc preservados e foco devolvido; Exportar desabilitado com motivo em texto; verificado em 390, 768, 1366×768 e 1440 px sem rolagem horizontal da página e com alvos ≥44 px em ponteiro grosso.
16. `/dashboards` (05M) conforme §3 e §4: filtros e aba na URL (Voltar restaura); uma série por gráfico em `--chart-1`, sem barra empilhada, sem animação, gráfico por `React.lazy` com resumo em `role="img"`, valores exatos em texto e tabela alternativa; delta sem cor de bom/ruim; ausência nunca vira zero; movimento e estoque em grupos separados e sem total entre PAs; todo indicador com drill por botão para `/relatorios` filtrado; Conciliação com selo de Demonstração e "Sem SAP" fora dela; verificado em 390, 768, 1366×768, 1440×900 e 1920×1080 sem rolagem horizontal da página, com alvos ≥44 px em ponteiro grosso e o que fica fora do escopo dito em texto.
