# Schema de retorno · Geração de DARF como adquirente (RAD)

**Revisão da fonte:** Draft 2020-12 · versão 1.0.0 informada pela página. **Consulta:** 17/12/2026, sha256 `b91cfccb312115fee59972435e305dab33535ef9ada823da20e51b936a5f7129` (não vendorizado). **Aplicação na harness:** [07](../../SPEC-07-darf-opcional.md), adiada.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/schemas/gerar-darf-ad-retorno.schema.json) · [Índice do pacote](00-indice.md)

## Objeto validado

O documento oficial define `GerarDARFAdRetorno`. Desde 07/12/2026 valida o **arquivo de retorno** da geração assíncrona (baixado via `urlAssinada`), não mais uma resposta síncrona. Os dois ramos (sucesso e erro) exigem `tiqueteSolicitacao` (texto não vazio). No ramo de sucesso só `tiqueteSolicitacao` e `cdRetorno` são exigidos; `darf` e `informacoesPagamento` são opcionais, mas fechados quando presentes. O body enviado no POST tem contrato próprio. A raiz seleciona exatamente uma das variantes, sucesso ou erro. Quando `informacoesPagamento` vem, exige dataVencimento além de principal e total. Falha de validação após POST exige revisão do resultado remoto antes de qualquer nova emissão.

## Dicionário técnico

A obrigatoriedade é relativa ao pai e à variante selecionada. `[]` indica o item de uma lista. Objeto fechado rejeita propriedades desconhecidas. Ativar verificação de format. Um campo opcional omitido é diferente de enviar null.

| Variante | Caminho no JSON | Tipo | Obrigatório no pai | Restrição |
| --- | --- | --- | --- | --- |
| retornoSucesso | `$` | object | raiz | objeto fechado |
| retornoSucesso | `tiqueteSolicitacao` | string | sim | compr. mín. 1 |
| retornoSucesso | `cdRetorno` | string | sim | constante DARF_GERADO |
| retornoSucesso | `darf` | object | não | objeto fechado |
| retornoSucesso | `darf.chavePIX` | string | sim | compr. mín. 1 |
| retornoSucesso | `darf.codigoBarras` | string | sim | compr. mín. 1 |
| retornoSucesso | `darf.linkDarfPDF` | string | sim | formato uri |
| retornoSucesso | `informacoesPagamento` | object | não | objeto fechado |
| retornoSucesso | `informacoesPagamento.dataVencimento` | string | sim | formato date |
| retornoSucesso | `informacoesPagamento.valorDarfPrincipal` | number | sim | múltiplo de 0.01 |
| retornoSucesso | `informacoesPagamento.valorDarfTotal` | number | sim | múltiplo de 0.01 |
| retornoErro | `$` | object | raiz | objeto fechado |
| retornoErro | `tiqueteSolicitacao` | string | sim | compr. mín. 1 |
| retornoErro | `cdRetorno` | string | sim | valores DFE_NAO_ENCONTRADO, VALOR_PARCIAL_SUPERIOR_DFE, CNPJ_NAO_ADQUIRENTE, DADOS_DE_ENTRADA_INVALIDOS |
| retornoErro | `mensagem` | string | sim | compr. mín. 1 |
| retornoErro | `dadosInvalidos` | array | não | mín. itens 1 |
| retornoErro | `dadosInvalidos[]` | string | item | compr. mín. 1 |


## Regra condicional do erro

O if/then do schema exige dadosInvalidos quando cdRetorno é DADOS_DE_ENTRADA_INVALIDOS. A lista, quando presente, exige pelo menos um item textual não vazio.

## Validação documental realizada

O exemplo de erro passou. O de sucesso falhou no ramo de data: dataMaximaPagamento é adicional e dataVencimento está ausente. Em cópia local para diagnóstico, trocar apenas o nome do campo fez o mesmo exemplo passar. Esta experiência não comprova qual variante a produção envia. Validação feita em 06/12/2026, contra a versão anterior do schema (sem `tiqueteSolicitacao`); não refeita na 02G porque a SPEC 07 está adiada. O exemplo de sucesso publicado em 17/12/2026 ainda usa `dataMaximaPagamento`.

## Orientação para a persistência

Validar o bruto antes de alterar o modelo Prisma. Para reprodução, gravar hash do artefato, revisão do schema, instante e resultado de validação, com erro por caminho. Preservar os números fiscais em Decimal no Python e NUMERIC no PostgreSQL. Diante de contrato incompatível, manter a última visão íntegra e expor o lote pendente de análise.

## Aceite para o Build

- Trocar apenas dataMaximaPagamento por dataVencimento no exemplo oficial sintético, conservando o valor, valida o ramo de sucesso no teste documental.
- No retorno DADOS_DE_ENTRADA_INVALIDOS, omitir dadosInvalidos ou enviá-lo vazio deve falhar.

## Leituras necessárias

[Geração de DARF como adquirente (RAD)](08-darf-rad.md) · [Índice da documentação e roteiro da harness](00-indice.md)
