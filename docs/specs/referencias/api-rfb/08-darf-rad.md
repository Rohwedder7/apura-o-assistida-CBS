# Geração de DARF como adquirente (RAD)

**Revisão da fonte:** 1.2 · 11/12/2026. **Consulta:** 17/12/2026 (antes: 1.0, 06/12/2026). **Aplicação na harness:** [07](../../SPEC-07-darf-opcional.md), adiada.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/gerar-darf-ad.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

`POST https://api.receitafederal.gov.br/apuracao-cbs/v2/rad/{cnpj}` (Produção) ou `…/prr-apuracao-cbs/v2/rad/{cnpj}` (Produção Restrita), Bearer, JSON. **Desde a 1.1 (07/12/2026) a operação é assíncrona**: segue o [guia comum](01-fluxo-assincrono.md) (201 com `tiqueteSolicitacao` e `tEASegundos`, situação, link e download do arquivo de retorno via `urlAssinada`). O caminho recebe o CNPJ-base de 8 dígitos. A cota de 4 por dia não se aplica.

Corpo: um objeto com `urlRetorno` (`""` sem webhook), `chaveDFE` (lista de 1 a 99 chaves de 44 posições), `opcaoPagamento` (`PAGAMENTO_TOTAL` ou `PAGAMENTO_PARCIAL`) e, na parcial, `valorDarfParcial` como lista na mesma ordem e do mesmo tamanho de `chaveDFE`. A soma dos principais do DARF deve ser de pelo menos R$ 10,00; abaixo disso a situação devolve `DADOS_PAGAMENTO_RAD_INVALIDOS`.

## Exemplo sintético de entrada

```json
{"urlRetorno":"","chaveDFE":["CHAVE-SINTETICA-PARA-SIMULADOR"],"opcaoPagamento":"PAGAMENTO_PARCIAL","valorDarfParcial":[75.25]}
```

Exemplo para um transporte simulado.

## Resultado e tratamento

Erros na abertura: 400 `REQUISICAO_INVALIDA` ou `DADOS_DE_ENTRADA_INVALIDOS` (quantidades divergentes, chave duplicada, com `dadosInvalidos` como objeto), 401 `NAO_AUTORIZADO`, 500 `ERRO_INTERNO`. Erros de processamento chegam na [situação](06-situacao.md): `DFE_NAO_ENCONTRADO`, `DFE_SEM_VALOR_PARA_PAGAMENTO`, `CNPJ_NAO_ADQUIRENTE`, `VALOR_PARCIAL_SUPERIOR_DFE`. O arquivo de retorno traz `tiqueteSolicitacao`, `cdRetorno=DARF_GERADO`, `darf` (PIX, código de barras, link do PDF) e `informacoesPagamento`.

## Incompatibilidades registradas

- O exemplo e a tabela usam `informacoesPagamento.dataMaximaPagamento`; o [schema](16-schema-darf-rad.md) exige `dataVencimento` e fecha o objeto.
- No schema RAD, `darf` e `informacoesPagamento` são opcionais no sucesso (só `tiqueteSolicitacao` e `cdRetorno` são exigidos); a página diz que estão presentes quando `DARF_GERADO`.
- `dadosInvalidos` é objeto nos exemplos e lista de texto no schema; os códigos de erro do schema não incluem `DFE_SEM_VALOR_PARA_PAGAMENTO` nem `DADOS_PAGAMENTO_RAD_INVALIDOS`.
- **Forma de entrega do DARF pronto não confirmada** (lacuna da 02G): mesmo `/download/{tiquete}`? `linkDarfPDF` é URL assinada?

## Decisão para a aplicação

Adiada por decisão do usuário (17/12/2026): sem emissão e sem tela de histórico. Se retomada: intenção persistida antes do POST, solicitante e aprovador separados, PIX, código de barras e link do PDF protegidos, timeout = verificação manual sem nova emissão. A geração da guia não prova arrecadação.

## Aceite para o Build (quando a SPEC 07 for retomada)

- Testar total e parcial, adquirente incompatível, documento ausente, valor superior ao documento e soma abaixo de R$ 10,00.
- Simular timeout depois do envio e demonstrar que nova tentativa não emite segunda guia.
- Percorrer upload SAP, conciliação, reprocessamento e exportação sem qualquer chamada de geração.

## Leituras necessárias

[Schema de retorno · Geração de DARF como adquirente (RAD)](16-schema-darf-rad.md) · [Pagamentos que extinguem débitos do contribuinte](04-pagamentos.md) · [Recolhimentos como adquirente](05-recolhimentos.md)
