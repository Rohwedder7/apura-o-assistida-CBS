# Geração de DARF como contribuinte (PCONT)

**Revisão da fonte:** 1.2 · 11/12/2026. **Consulta:** 17/12/2026 (antes: 1.0, 06/12/2026). **Aplicação na harness:** [07](../../SPEC-07-darf-opcional.md), adiada.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/gerar-darf-contrib.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

`POST https://api.receitafederal.gov.br/apuracao-cbs/v2/pcont/{cnpj}` (Produção) ou `…/prr-apuracao-cbs/v2/pcont/{cnpj}` (Produção Restrita), Bearer, JSON. **Desde a 1.1 (07/12/2026) a operação é assíncrona**: 201 com `tiqueteSolicitacao` e `tEASegundos`, acompanhamento pela [situação](06-situacao.md) e arquivo de retorno por download via `urlAssinada`. O caminho recebe a **raiz** do CNPJ (8 dígitos); um dos exemplos ainda mostra 14. A cota de 4 por dia não se aplica.

Corpo: `urlRetorno` (`""` sem webhook), `pa` (`MM/AAAA`), `opcaoPagamento` (`PAGAMENTO_TOTAL` ou `PAGAMENTO_PARCIAL`) e `valorDarfParcial` (número 18,2) na parcial.

## Exemplo sintético de entrada

```json
{"urlRetorno":"","pa":"11/2026","opcaoPagamento":"PAGAMENTO_TOTAL"}
```

Exemplo para um transporte simulado.

## Resultado e tratamento

Erros na abertura: 400 `REQUISICAO_INVALIDA`, 401 `NAO_AUTORIZADO`, 500 `ERRO_INTERNO`. Erros de processamento na situação: `DEBITOS_NAO_ENCONTRADOS`, `PA_SEM_SALDO_DEVEDOR`, `VALOR_PARCIAL_SUPERIOR_TOTAL`, `PCONT_RECUSADO`, `PCONT_EXPIRADO`. O arquivo de retorno traz `tiqueteSolicitacao`, `cdRetorno=DARF_GERADO`, `darf` e `informacoesPagamento` com principal, multa, juros e total em colunas próprias.

## Incompatibilidades registradas

- O exemplo e a tabela usam `informacoesPagamento.dataMaximaPagamento`; o [schema](17-schema-darf-pcont.md) exige `dataVencimento` e fecha o objeto.
- Os códigos de erro do schema (`DFE_NAO_ENCONTRADO`, `VALOR_PARCIAL_SUPERIOR_DFE`, `CNPJ_NAO_ADQUIRENTE`, `DADOS_DE_ENTRADA_INVALIDOS`) são os do RAD; os códigos PCONT publicados na situação não estão no schema.
- **Forma de entrega do DARF pronto não confirmada** (lacuna da 02G).

## Decisão para a aplicação

Adiada por decisão do usuário (17/12/2026): sem emissão e sem tela de histórico. A consulta incremental de pagamentos e esta operação têm efeitos diferentes; a geração da guia não prova arrecadação.

## Aceite para o Build (quando a SPEC 07 for retomada)

- No simulador, parcial exige valor e total usa apenas competência e opção. Testar resposta com multa e juros e validar que o total exibido usa o valor recebido.
- Simular timeout depois do envio e demonstrar que nova tentativa não emite segunda guia.
- Percorrer upload SAP, conciliação, reprocessamento e exportação sem qualquer chamada de geração.

## Leituras necessárias

[Schema de retorno · Geração de DARF como contribuinte (PCONT)](17-schema-darf-pcont.md) · [Pagamentos que extinguem débitos do contribuinte](04-pagamentos.md) · [Recolhimentos como adquirente](05-recolhimentos.md)
