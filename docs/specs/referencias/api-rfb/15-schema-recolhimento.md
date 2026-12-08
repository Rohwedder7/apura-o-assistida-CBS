# Schema de retorno · Recolhimentos como adquirente

**Revisão da fonte:** Draft 2020-12 · versão 1.0.0 informada pela página. **Consulta:** 06/12/2026. **Aplicação na harness:** 02B e 04C.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/schemas/recolhimento-retorno.schema.json) · [Índice do pacote](00-indice.md)

## Objeto validado

O documento oficial define `RecolhimentoRetorno`. Valida o JSON UTF-8 obtido na URL assinada. A resposta HTTP 201 que abre a consulta tem outro formato. A coleção pagamentos carrega apenas RAD. niFornecedor é obrigatório na composição. O vencimento é date neste recurso, mesmo para RAD, enquanto o schema de pagamentos na perspectiva do fornecedor usa date-time no ramo RAD.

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
| comum | `apuracao[].pagamentos[]` | object | item | objeto fechado |
| comum | `apuracao[].pagamentos[].numeroDARF` | string | sim | padrão `^\d{17}$` |
| comum | `apuracao[].pagamentos[].tipo` | integer | sim | constante 1 |
| comum | `apuracao[].pagamentos[].composicao` | array | sim | mín. itens 1 |
| comum | `apuracao[].pagamentos[].composicao[]` | object | item | objeto fechado |
| comum | `apuracao[].pagamentos[].composicao[].sequencial` | integer | sim | mín. 1, máx. 99999999 |
| comum | `apuracao[].pagamentos[].composicao[].pa` | string | sim | padrão `^(0[1-9]\|1[0-2])\/\d{4}$` |
| comum | `apuracao[].pagamentos[].composicao[].vencimento` | string | sim | formato date |
| comum | `apuracao[].pagamentos[].composicao[].niFornecedor` | string | sim | padrão `^\d{14}$` |
| comum | `apuracao[].pagamentos[].composicao[].chaveDFE` | string | não | compr. mín. 1, compr. máx. 100 |
| comum | `apuracao[].pagamentos[].composicao[].principal` | number | sim | múltiplo de 0.01 |
| comum | `apuracao[].pagamentos[].composicao[].multa` | number | sim | múltiplo de 0.01 |
| comum | `apuracao[].pagamentos[].composicao[].juros` | number | sim | múltiplo de 0.01 |
| comum | `apuracao[].pagamentos[].composicao[].total` | number | sim | múltiplo de 0.01 |


## Validação documental realizada

O exemplo publicado de arquivo final passou pelo validador Draft 2020-12 com verificação de formatos e JSON lido em decimal exato.

## Orientação para a persistência

Validar o bruto antes de alterar o modelo Prisma. Para reprodução, gravar hash do artefato, revisão do schema, instante e resultado de validação, com erro por caminho. Preservar os números fiscais em Decimal no Python e NUMERIC no PostgreSQL. Diante de contrato incompatível, manter a última visão íntegra e expor o lote pendente de análise.

## Aceite para o Build

- Rejeitar vencimento com componente de hora neste arquivo.
- Aceitar composição sem chaveDFE e rejeitar a mesma composição quando omitido niFornecedor.

## Leituras necessárias

[Recolhimentos como adquirente](05-recolhimentos.md) · [Índice da documentação e roteiro da harness](00-indice.md)
