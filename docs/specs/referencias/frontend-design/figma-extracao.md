# Template da rota de Conciliações · extração do Figma

Imagem: [Conciliacao-Template-Design.png](Conciliacao-Template-Design.png). Fonte: arquivo Figma Community `vIx7a1cd0sdvmWXS1RpE4V`, frame editável `412:220` (1440×900). O nó `28:496` indicado no link é apenas a imagem achatada da capa. Extração em 07/12/2026 pelo MCP do Figma.

**Decisão do usuário (07/12/2026):** adotar este template **somente no painel de análise** da rota `/conciliacoes` (sem o menu lateral escuro), sem bordas pontilhadas/tracejadas. É uma mudança de identidade (classe U3) e substitui, onde conflitar, a revisão 05F do DESIGN.md.

**Licença:** o próprio arquivo declara uso gratuito para fins educacionais e pede contato com o autor para licença comercial. Reproduzir layout e medidas com componentes próprios; **não** copiar logotipo, ícones, avatares, ilustrações ou textos do arquivo. Ícones: Lucide.

## Tokens do template

| Papel | Valor | Observação de uso |
| --- | --- | --- |
| Primária | `#006AFF` | Fundo com texto branco (4,66:1) |
| Preto | `#1A1919` | Texto principal |
| Cinza 02 | `#656575` | Texto secundário (usar este para texto) |
| Cinza 03 | `#A3A3A3` | Só decoração: reprova contraste como texto |
| Fundo da coluna de resumo | `#F8F7F1` | |
| Fundo de card de resumo | `#FDFDFD` | |
| Verde | `#52C93F` | Só ponto/fatia; texto precisa de tom mais escuro medido |
| Vermelho | `#FF2727` | Só ponto/fatia; texto precisa de tom mais escuro medido |
| Divisor | `rgba(163,163,163,.25)` | Linha sólida de 1 px |
| Borda de campo | `#DEDEDE` | Medir: controle precisa de 3:1; escurecer se reprovar |
| Sombra de card | `0 8px 24px rgba(69,69,80,.10)` | Cards sem borda |
| Raios | card 8 · botão e item de menu 4 · campo 8 · busca 12 · chip 4 | |

Tipografia do template: Inter. O projeto mantém Geist (local) para não criar dependência. Escala: valor de KPI 28/40 bold; título da coluna 20/30 medium; título de card de resumo 18/24 medium; título de card 16/24 semibold; corpo 16/24; apoio 14; selo 12/16.

## Estrutura (1440 px)

1. **Sidebar do template: NÃO usar.** Decisão do usuário (07/12/2026): o menu lateral escuro não entra no projeto. O shell atual (sidebar clara, topbar, navegação) permanece inalterado; o template vale apenas para o painel de análise (itens 2 e 3).
2. **Coluna de resumo** 344 px, fundo `#F8F7F1`, padding 32×28, gap 16. Título + linha de data. Dois cards de KPI (cabeçalho com selo à direita e divisor; valor grande + indicador; duas linhas de apoio). Um card com rosca de 146 px e legenda (bolinha, rótulo, valor).
3. **Área principal** padding 28. Busca no topo à direita (366×48, sem borda, sombra, raio 12). Três cards empilhados, gap 20:
   - card de filtros: título, campos de 48 px em linha (o par data/hora é segmentado) e botão primário;
   - card de lista: título + "Filtrar" à direita; cabeçalho de colunas em cinza leve; linhas de 56 px separadas por divisor sólido; identificador em chip cinza; situação com bolinha + palavra; botão "Detalhes" primário compacto;
   - card de gráfico: título, seletor, legenda à direita e gráfico.

## Mapeamento para `/conciliacoes`

| Template | Nosso conteúdo (somente dados que já existem) |
| --- | --- |
| Todays Statistics + data | "Resumo do período" + PA e raiz |
| Card Income | Débito apurado · Receita |
| Card Expences | Débito apurado · SAP, com a diferença SAP − Receita no lugar do percentual |
| Hire vs Cancel | Distribuição por situação (rosca + legenda com contagens) |
| Search here | Busca por trecho da chave (`q`) |
| Car Availability | Contexto e filtros: ambiente, raiz, PA, métrica, corte, cobertura e situação |
| Live Car Status | Documentos: nº, chave, situação, Receita, SAP, diferença, Detalhes |
| Earning Summary | Ponte Receita → SAP (não há série histórica; não inventar) |
| Notificações | Omitir: a capacidade não existe |
| Logotipo e menu lateral | Não aplicar: shell atual inalterado |

## Invariantes que o template não revoga

- Valores decimais exatos (`lib/money.ts`), chaves e CNPJ como texto, sem dado inventado (nada de "comparado a ontem").
- Situação nunca só por cor: bolinha/ícone + palavra.
- Marca de Demonstração continua visível em texto (selo sólido, sem tracejado).
- Estados de carregamento, vazio, erro e sucesso; teclado, foco visível, contraste AA; 390/768/1440 sem rolagem horizontal (abaixo de 1280 px a coluna de resumo empilha).
- Estado na URL, detalhe do documento e paginação continuam funcionando.
