# SPEC 05G · Painel de análise de conciliações e menu lateral retrátil

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** `/conciliacoes` no layout do template governante, sem bordas tracejadas, e navegação lateral clara que expande por hover ou foco.

**Entrada.** [05C · Organizar a navegação e o contexto fiscal da aplicação](SPEC-05C-shell-e-navegacao.md) e [05D · Apresentar conciliações e relatórios com dados honestos](SPEC-05D-conciliacoes-e-relatorios.md).

**Rastreabilidade.** RF-01, RF-06, RF-07, RF-10. Não cria cenário de aceite novo; AT-01 continua pendente e AT-20 foi implementado na 05B.

**Pontos de partida no repositório.** apps/web/src/pages/reconciliations, apps/web/src/components/shell, apps/web/src/components/app-shell.tsx, apps/web/src/index.css, DESIGN.md.

## Implementação

1. DESIGN.md (tokens `--analise-*`, navegação, fim do tracejado) antes do código.
2. Painel conforme DESIGN.md §3 e §4 e [referência](referencias/frontend-design/figma-extracao.md).
3. Navegação lateral recolhida com expansão sobreposta.

Substitui, onde conflitar: a "moldura tracejada" da 05C (item 4), o botão de recolher e a preferência local da S1, e, em `/conciliacoes`, a barra de contexto superior.

## Contrato desta entrega

Somente frontend; `GET /api/demo/dashboard` e a URL (`situacao`, `q`, `pagina`, `doc`) inalterados. Dinheiro em texto decimal e `bigint`; a geometria do gráfico é só visual.

Desvios do template: sem menu escuro, logotipo, avatares, notificações, comparação temporal, percentuais, série histórica, seletor de período ou "Filtrar" sem efeito; ponte em cascata no lugar do gráfico de área; sinais e Geist do projeto; campos de contexto somente leitura; situação filtrada por chips.

## Critérios de aceite

- [ ] Em 1440 px há trilho, coluna de resumo de 344 px e área principal com busca, contexto e filtros, documentos e ponte.
- [ ] Não há borda tracejada ou pontilhada em nenhuma tela; a Demonstração continua escrita em texto.
- [ ] Ambiente, raiz, PA e corte permanecem visíveis ao rolar em ≥1024 px.
- [ ] A ponte fecha em centavos e os valores exatos estão em texto.
- [ ] Filtros, busca, paginação, detalhe, URL e retorno de foco da 05D continuam funcionando.
- [ ] O menu expande por hover e teclado, recolhe ao sair e por Esc, sem deslocar o conteúdo; abaixo de 1024 px o drawer não muda.
- [ ] Em 390, 768 e 1440 px não há rolagem horizontal da página.
- [ ] O Fiscal revisa rótulos de situação e a apresentação da diferença antes de uso com dado real (pendente; não é coberto por teste de software).
- [ ] A licença do template para uso comercial é confirmada com o autor antes de publicar (pendente).

## Passagem para a próxima etapa

Painel pronto para trocar a fixture pelo resultado do motor (04A).
