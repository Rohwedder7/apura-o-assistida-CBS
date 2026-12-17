# SPEC 05J · Relatórios refatorados: tabela densa, ordenação, filtros, colunas e exportação

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** `/relatorios` passa a ser uma mesa de trabalho profissional: barra de filtros com chips, faixa de contexto compacta, quatro indicadores principais por visão, tabela densa com ordenação no servidor, rodapé de totais igual aos indicadores, colunas configuráveis, detalhe em drawer e exportação CSV/XLSX. Pedido do responsável fiscal: "Refatore toda a rota de relatórios, precisa estar profissional e melhor". Classe de UI U2.

**Entrada.** [05H · Relatórios por documento](SPEC-05H-relatorios-e-conciliacao.md), [05I · Receita lida do banco](SPEC-05I-relatorios-fonte-receita-banco.md), [06E · ambientes reais](SPEC-06E-producao-restrita.md), [02F · vigência](SPEC-02F-vigencia.md) e o [DESIGN.md](../../DESIGN.md) (§3 `/relatorios`, §4 tabela densa, chips, diálogo de colunas e drawer, §10 aceite 14).

**Rastreabilidade.** RF-01, RF-06, RF-07, RF-10. Evidência de software; `aprovacaoFiscal = NAO_APROVADA`. Sem Prisma, migration ou rota interna nova. Teto de leitura inalterado (50 páginas × 1000 fatos).

**Pontos de partida no repositório.** apps/api/cbs/relatorios.py, apps/api/cbs/relatorios_api.py, apps/api/cbs/relatorios_exportacao.py, apps/web/src/lib/relatorios.ts, apps/web/src/lib/relatorios-colunas.ts, apps/web/src/lib/api.ts, apps/web/src/pages/reports, harness/smoke_relatorios.py.

## Contrato desta entrega (aditivo)

- **Regras só na FastAPI.** Filtro, ordenação, paginação, totais, exportação e bloqueio são decididos pelo servidor; a web só monta a URL e exibe. Ausente nunca vira 0; apropriado não é disponível; sem saldo líquido, DARF ou gráfico.
- **Ordenação (F1).** `GET /documentos` aceita `ordenar` em `situacao|nota|chave|parceiro|operacao|emissao|atualizacao|contribuicao|apurado|apropriado|a_apropriar|saldo_credor|extinto|suspenso|saldo_devedor|receita|sap|delta` e `direcao=asc|desc` (padrão `asc`). Valores monetários comparados como `Decimal`, nota como inteiro, datas como instante; ausentes sempre no fim nas duas direções; desempate pela ordem atual. Campo de outra visão ou `contribuicao` sem indicador = 422 `INVALID` sem ecoar. Sem `ordenar`, a ordem atual é mantida. A resposta traz `ordenacao{campo,direcao}`.
- **Totais (F1).** A resposta de `/documentos` traz `totais:[{operacao, colunas:[{id, valor|null, documentos, semValor, parcial}], multiplosRegistros}]` sobre o conjunto filtrado inteiro (todas as páginas, inclusive o indicador escolhido), separados por operação (entrada nunca somada com saída), calculados pelas mesmas funções dos indicadores: rodapé = KPI. Na conciliação, `multiplosRegistros` conta documentos com mais de um registro da Receita (célula "não somado", soma com ressalva).
- **Item (F1/F2).** Ganha `emissao` (menor dos registros), `atualizacao` (maior), `origens[]`, `modelos[]` e `serie` (derivada da chave com a mesma guarda do número: 44 dígitos, modelo 55/65 coerente).
- **Filtros (F2).** `origem`, `modelo` (inteiros; casam se algum registro casar), `serie` (1–3 dígitos), `valorCampo` + `valorMin`/`valorMax` (string decimal; mín > máx = 422), `emissaoDe/Ate` e `atualizacaoDe/Ate` (`YYYY-MM-DD`, inclusivas, no fuso America/Sao_Paulo; de > até = 422). Documento sem o atributo sai do recorte e conta em `semAtributo` (`origem`, `modelo`, `serie`, `emissao`, `atualizacao`, `valor`, além de `parceiro` e `nota`). `/resumo` ganha `opcoes{origens,modelos,series}` calculadas antes dos filtros.
- **Exportação (F3).** `GET /api/v1/relatorios/exportacao?formato=csv|xlsx` com os mesmos filtros, `indicador`, `ordenar` e `direcao`, sem paginação. Ordem: sessão (401) → regra de ambiente real só ADMIN (403 `FORBIDDEN`) → todo ambiente diferente de `demo` = 403 `EXPORTACAO_BLOQUEADA_ATE_06A` **antes de ler dados**, inclusive para ADMIN. `/ambientes` ganha `exportacao{permitida,motivo}`. Todas as colunas da visão; contexto (ambiente, matriz, PA, corte, cobertura, filtros, "calculado pela aplicação", aprovação fiscal) em aba "Contexto" (XLSX) ou colunas repetidas (CSV). CSV UTF-8 com BOM, `;`, CRLF, vírgula decimal. XLSX com chave, CNPJ e dinheiro em célula de texto. Texto que comece (inclusive após espaços) por `=`, `+`, `-`, `@`, tabulação, CR ou variantes de largura total recebe `'` na frente; dinheiro validado segue caminho próprio (−2,00 intacto). Ausente = "Não informado". Sem truncamento: acima de 50.000 documentos = 422 `EXPORTACAO_ACIMA_DO_LIMITE`. `Content-Disposition` sem CNPJ, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. Fonte indisponível = 503 sem arquivo parcial. Log só resultado, formato, contagem e latência.
- **Tela.** Ordem, larguras e componentes no DESIGN.md §3/§4. Estado na URL (filtros, `ordenar`, `direcao`, `tamanho` 10|25|50|100 com padrão 25, `pagina`, `doc`). Colunas visíveis por visão em `localStorage` `cbs.relatorios.colunas.v1` (só ids, validado). Na demonstração, a tela só abre o primeiro escopo quando a URL não informa matriz nem PA.

## Critérios de aceite

- [x] Regressão vermelha antes do código: `ordenar=apurado` com 9,00, 100,00 e ausente ordena por valor (não por texto) nas duas direções, ausente no fim.
- [x] A ordenação vale entre páginas (a concatenação das páginas é a lista ordenada inteira).
- [x] Rodapé = KPI = soma de todas as páginas em centavos; totais sintéticos preservados (505,00, 150,00, 110,00, 130,00; 633,00, 573,00).
- [x] Um filtro altera resumo, lista e exportação igualmente; atributo ausente conta em `semAtributo`; mín > máx e campo inválido = 422 sem eco.
- [x] Exportação de ambiente real = 403 `EXPORTACAO_BLOQUEADA_ATE_06A` sem ler a fonte (fonte espiã), inclusive ADMIN; CSV com BOM, `;`, CRLF e vírgula; XLSX com texto; injeção de fórmula neutralizada; chaves de 44 dígitos íntegras.
- [x] Tela conforme DESIGN.md §10 item 14 nas larguras 390, 768, 1366×768, 1440×900 e 1920×1080, com teclado, foco e console limpo (inspeção no navegador ou pendência declarada).
- [x] Gates de qualidade e segurança aprovados; smoke dos relatórios (ordenação e exportação) em projeto Docker descartável.

## Evidência (2026-12-17, Build)

- Regressão vermelha: `test_05j_ordenar_apurado_por_decimal_com_ausente_no_fim` falhou antes da implementação (TypeError: `documentos()` sem `ordenar`), passou depois.
- pytest 1590 (domínio, API e exportação novos: `test_relatorios_dominio.py`, `test_relatorios_api.py`, `test_relatorios_exportacao.py`); web 251/251; build da web; `gate qualidade` e `gate seguranca` aprovados.
- `smoke_relatorios.py` estendido e aprovado no projeto descartável `cbs-rel05j` (porta 18090, derrubado com `down -v`): 12 documentos estáveis em 6 páginas, rodapé = indicador, CSV na ordem da tela, XLSX válido, ambiente real 403. `zoneinfo` America/Sao_Paulo presente na imagem da API.
- Navegador (correção visual única): Medido no Chromium headless do Playwright via CDP (script fora do repositório), projeto descartável `cbs-rel05j-ui` (porta 18091, dados sintéticos, `down -v`): sem rolagem horizontal da página em 390, 768, 1280, 1366, 1440 e 1920 (scrollWidth = clientWidth nas 4 visões); tabela padrão em 1280 com 1127 px na região de 1127 (Créditos; Conciliação 1123) e em 1366 com 1213/1213; cabeçalho e rodapé `sticky`, Situação e Documento `sticky` com fundo opaco; linhas visíveis na carga inicial: 1–2 em 1366×768, 3–5 em 1440×900, 5–8 em 1920×1080 (a tabela começa em ~610–730 px); drawer abre por Enter com foco no “Fechar” (720 px; 390 px em 390), Esc e Voltar do navegador fecham e devolvem o foco ao “Detalhes” da linha; ordenação por Enter no cabeçalho mantém o foco e aplica `aria-sort`; estados filtro sem resultado, escopo sem dados e página além do total exibidos; console sem exceção JS (só o log 404 esperado do escopo vazio); rede só na mesma origem. Corrigido no ciclo: Situação não era fixa (o `relative` vencia o `sticky`), tabela larga demais em 1280/1366 (e na Conciliação até em 1920), tabela abaixo da dobra em 1366×768, indicadores e rodapé altos demais, campo Série desalinhado, foco inicial do drawer e perda de foco ao ordenar. Capturas antes/depois no scratchpad da sessão (não versionadas).

## Fora do escopo

Saldo líquido (04E), DARF (07), gráficos, exportação de dado real (06A), SAP real e chave alfanumérica.

## Recuperação

Sem migration: reverter o commit da fatia restaura a 05I. A preferência de colunas é local ao navegador e descartada se inválida.
