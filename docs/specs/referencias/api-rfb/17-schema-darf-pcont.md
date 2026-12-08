# Schema de retorno · Geração de DARF como contribuinte (PCONT)

**Revisão da fonte:** Draft 2020-12 · versão 1.0.0 informada pela página. **Consulta:** 06/12/2026. **Aplicação na harness:** 07 opcional.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/schemas/gerar-darf-contrib-retorno.schema.json) · [Índice do pacote](00-indice.md)

## Objeto validado

O documento oficial define `GerarDARFContribRetorno`. Valida a resposta síncrona de geração. O body enviado no POST tem contrato próprio. O sucesso PCONT exige, além de vencimento, principal e total, os campos monetários de multa e juros. Validar a presença ainda que o valor seja zero. Manter os estados gerado e arrecadado separados no domínio.

## Dicionário técnico

A obrigatoriedade é relativa ao pai e à variante selecionada. `[]` indica o item de uma lista. Objeto fechado rejeita propriedades desconhecidas. Ativar verificação de format. Um campo opcional omitido é diferente de enviar null.

| Variante | Caminho no JSON | Tipo | Obrigatório no pai | Restrição |
| --- | --- | --- | --- | --- |
| retornoSucesso | `$` | object | raiz | objeto fechado |
| retornoSucesso | `cdRetorno` | string | sim | constante DARF_GERADO |
| retornoSucesso | `darf` | object | sim | objeto fechado |
| retornoSucesso | `darf.chavePIX` | string | sim | compr. mín. 1 |
| retornoSucesso | `darf.codigoBarras` | string | sim | compr. mín. 1 |
| retornoSucesso | `darf.linkDarfPDF` | string | sim | formato uri |
| retornoSucesso | `informacoesPagamento` | object | sim | objeto fechado |
| retornoSucesso | `informacoesPagamento.dataVencimento` | string | sim | formato date |
| retornoSucesso | `informacoesPagamento.valorDarfPrincipal` | number | sim | múltiplo de 0.01 |
| retornoSucesso | `informacoesPagamento.valorDarfMulta` | number | sim | múltiplo de 0.01 |
| retornoSucesso | `informacoesPagamento.valorDarfJuros` | number | sim | múltiplo de 0.01 |
| retornoSucesso | `informacoesPagamento.valorDarfTotal` | number | sim | múltiplo de 0.01 |
| retornoErro | `$` | object | raiz | objeto fechado |
| retornoErro | `cdRetorno` | string | sim | valores DFE_NAO_ENCONTRADO, VALOR_PARCIAL_SUPERIOR_DFE, CNPJ_NAO_ADQUIRENTE, DADOS_DE_ENTRADA_INVALIDOS |
| retornoErro | `mensagem` | string | sim | compr. mín. 1 |
| retornoErro | `dadosInvalidos` | array | não | mín. itens 1 |
| retornoErro | `dadosInvalidos[]` | string | item | compr. mín. 1 |


## Regra condicional do erro

O if/then do schema exige dadosInvalidos quando cdRetorno é DADOS_DE_ENTRADA_INVALIDOS. A lista, quando presente, exige pelo menos um item textual não vazio.

## Validação documental realizada

O exemplo de erro passou. O de sucesso falhou no ramo de data: dataMaximaPagamento é adicional e dataVencimento está ausente. Em cópia local para diagnóstico, trocar apenas o nome do campo fez o mesmo exemplo passar. Esta experiência não comprova qual variante a produção envia.

## Orientação para a persistência

Validar o bruto antes de alterar o modelo Prisma. Para reprodução, gravar hash do artefato, revisão do schema, instante e resultado de validação, com erro por caminho. Preservar os números fiscais em Decimal no Python e NUMERIC no PostgreSQL. Diante de contrato incompatível, manter a última visão íntegra e expor o lote pendente de análise.

## Aceite para o Build

- Remover valorDarfJuros da variante de sucesso válida: o schema deve recusar a resposta.
- Misturar chaves do ramo de erro no ramo de sucesso deve falhar. DADOS_DE_ENTRADA_INVALIDOS requer a lista dadosInvalidos.

## Leituras necessárias

[Geração de DARF como contribuinte (PCONT)](09-darf-pcont.md) · [Índice da documentação e roteiro da harness](00-indice.md)
