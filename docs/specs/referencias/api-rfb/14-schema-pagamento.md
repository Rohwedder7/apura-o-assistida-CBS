# Schema de retorno · Pagamentos que extinguem débitos do contribuinte

**Revisão da fonte:** Draft 2020-12 · versão 1.0.0 informada pela página. **Consulta:** 06/12/2026. **Aplicação na harness:** 02B e 04C.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/schemas/pagamento-retorno.schema.json) · [Índice do pacote](00-indice.md)

## Objeto validado

O documento oficial define `PagamentoRetorno`. Valida o JSON UTF-8 obtido na URL assinada. A resposta HTTP 201 que abre a consulta tem outro formato. O discriminador tipo escolhe entre dois formatos fechados. A data de arrecadação agrupa registros, enquanto pa pertence ao sequencial. O saldo de uma guia pode envolver vários itens e não deve duplicar no agrupamento.

## Dicionário técnico

A obrigatoriedade é relativa ao pai e à variante selecionada. `[]` indica o item de uma lista. Objeto fechado rejeita propriedades desconhecidas. Ativar verificação de format. Um campo opcional omitido é diferente de enviar null.

| Variante | Caminho no JSON | Tipo | Obrigatório no pai | Restrição |
| --- | --- | --- | --- | --- |
| comum | `tiqueteSolicitacao` | string | sim | compr. mín. 1 |
| comum | `ni` | string | sim | padrão `^\d{8}$` |
| comum | `niConsumidor` | string | sim | padrão `^(\d{11}\|\d{14})$` |
| comum | `geradoEm` | string | sim | formato date-time |
| comum | `apuracao` | array | sim | — |
| comum | `apuracao[]` | object | item | objeto fechado |
| comum | `apuracao[].dataArrecadacao` | string | sim | formato date |
| comum | `apuracao[].pagamentos` | array | sim | mín. itens 1 |
| pagamentoRAD | `apuracao[].pagamentos[]` | object | item | objeto fechado |
| pagamentoRAD | `apuracao[].pagamentos[].numeroDARF` | string | sim | padrão `^\d{17}$` |
| pagamentoRAD | `apuracao[].pagamentos[].tipo` | integer | sim | constante 1 |
| pagamentoRAD | `apuracao[].pagamentos[].niAdquirente` | string | sim | padrão `^\d{14}$` |
| pagamentoRAD | `apuracao[].pagamentos[].composicao` | array | sim | mín. itens 1 |
| pagamentoRAD | `apuracao[].pagamentos[].composicao[]` | object | item | objeto fechado |
| pagamentoRAD | `apuracao[].pagamentos[].composicao[].sequencial` | integer | sim | mín. 1, máx. 99999999 |
| pagamentoRAD | `apuracao[].pagamentos[].composicao[].pa` | string | sim | padrão `^(0[1-9]\|1[0-2])\/\d{4}$` |
| pagamentoRAD | `apuracao[].pagamentos[].composicao[].vencimento` | string | sim | formato date-time |
| pagamentoRAD | `apuracao[].pagamentos[].composicao[].niContribuinte` | string | não | padrão `^\d{14}$` |
| pagamentoRAD | `apuracao[].pagamentos[].composicao[].chaveDFE` | string | não | compr. mín. 1, compr. máx. 100 |
| pagamentoRAD | `apuracao[].pagamentos[].composicao[].principal` | number | sim | múltiplo de 0.01 |
| pagamentoRAD | `apuracao[].pagamentos[].composicao[].multa` | number | sim | múltiplo de 0.01 |
| pagamentoRAD | `apuracao[].pagamentos[].composicao[].juros` | number | sim | múltiplo de 0.01 |
| pagamentoRAD | `apuracao[].pagamentos[].composicao[].total` | number | sim | múltiplo de 0.01 |
| pagamentoPCONT | `apuracao[].pagamentos[]` | object | item | objeto fechado |
| pagamentoPCONT | `apuracao[].pagamentos[].numeroDARF` | string | sim | padrão `^\d{17}$` |
| pagamentoPCONT | `apuracao[].pagamentos[].tipo` | integer | sim | constante 2 |
| pagamentoPCONT | `apuracao[].pagamentos[].niContribuinte` | string | sim | padrão `^\d{14}$` |
| pagamentoPCONT | `apuracao[].pagamentos[].composicao` | array | sim | mín. itens 1 |
| pagamentoPCONT | `apuracao[].pagamentos[].composicao[]` | object | item | objeto fechado |
| pagamentoPCONT | `apuracao[].pagamentos[].composicao[].sequencial` | integer | sim | mín. 1, máx. 99999999 |
| pagamentoPCONT | `apuracao[].pagamentos[].composicao[].pa` | string | sim | padrão `^(0[1-9]\|1[0-2])\/\d{4}$` |
| pagamentoPCONT | `apuracao[].pagamentos[].composicao[].vencimento` | string | sim | formato date |
| pagamentoPCONT | `apuracao[].pagamentos[].composicao[].principal` | number | sim | múltiplo de 0.01 |
| pagamentoPCONT | `apuracao[].pagamentos[].composicao[].multa` | number | sim | múltiplo de 0.01 |
| pagamentoPCONT | `apuracao[].pagamentos[].composicao[].juros` | number | sim | múltiplo de 0.01 |
| pagamentoPCONT | `apuracao[].pagamentos[].composicao[].total` | number | sim | múltiplo de 0.01 |


## Validação documental realizada

O exemplo publicado de arquivo final passou pelo validador Draft 2020-12 com verificação de formatos e JSON lido em decimal exato.

## Orientação para a persistência

Validar o bruto antes de alterar o modelo Prisma. Para reprodução, gravar hash do artefato, revisão do schema, instante e resultado de validação, com erro por caminho. Preservar os números fiscais em Decimal no Python e NUMERIC no PostgreSQL. Diante de contrato incompatível, manter a última visão íntegra e expor o lote pendente de análise.

## Aceite para o Build

- Usar date-time com offset no vencimento do RAD e date no PCONT. Testar os formatos invertidos com verificação de formatos habilitada.
- Remover niAdquirente do cabeçalho RAD deve falhar. Adicionar chaveDFE à composição PCONT também deve falhar.

## Leituras necessárias

[Pagamentos que extinguem débitos do contribuinte](04-pagamentos.md) · [Índice da documentação e roteiro da harness](00-indice.md)
