# Geração de DARF como contribuinte (PCONT)

**Revisão da fonte:** 1.0 · 13/11/2026. **Consulta:** 06/12/2026. **Aplicação na harness:** 07 opcional.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/gerar-darf-contrib.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

`POST https://api.receitafederal.gov.br/apuracao-cbs/v2/pcont/{cnpj}`, Bearer, JSON, processamento síncrono. A tabela do path e a instrução de chamada indicam CNPJ de 14 dígitos. O corpo é um objeto com pa em MM/AAAA, opcaoPagamento e valorDarfParcial para a opção parcial. A opção total é exemplificada sem valor. A consulta incremental de pagamentos e esta operação têm roteiros e efeitos diferentes.

## Exemplo sintético de entrada

```json
{"pa":"11/2026","opcaoPagamento":"PAGAMENTO_TOTAL"}
```

Exemplo para um transporte simulado.

## Resultado e tratamento

No sucesso guardar principal, multa, juros e total em colunas próprias. A lista de códigos publicados menciona DF-e e adquirente também nesta página de PCONT; confirmar com o provedor a ocorrência efetiva por PA. Não inferir vínculo documental a partir desses nomes. No sucesso, conferir `cdRetorno=DARF_GERADO`, dados da guia e informações de pagamento. Em erro, a documentação enumera DFE_NAO_ENCONTRADO, VALOR_PARCIAL_SUPERIOR_DFE, CNPJ_NAO_ADQUIRENTE e DADOS_DE_ENTRADA_INVALIDOS. Este último inclui a lista de campos inválidos. Preservar o retorno literal para diagnóstico com acesso controlado.

## Incompatibilidade reproduzida

O exemplo de sucesso e a tabela usam `informacoesPagamento.dataMaximaPagamento`. O schema v1.0.0 exige `informacoesPagamento.dataVencimento` e proíbe campos adicionais no objeto. O teste de validação rejeita o exemplo oficial de sucesso e aceita o exemplo de erro. Registrar a variante recebida e interromper a classificação automática de sucesso até identificar o contrato efetivo. Um erro de validação local depois da chamada pode coexistir com uma emissão remota já realizada.

## Decisão para a aplicação

Habilitar emissão apenas na extensão financeira aprovada. Manter a intenção e seu identificador persistidos antes do POST, separar solicitante e aprovador e proteger PIX, código de barras e link do PDF. Timeout ou retorno inconsistente põe a intenção em verificação manual. A geração da guia não é evidência de arrecadação. Fechar o ciclo com a consulta financeira aplicável.

## Aceite para o Build

- No simulador, parcial exige valor e total usa apenas competência e opção. Testar resposta com multa e juros e validar que o total exibido usa o valor recebido.
- Simular timeout depois do envio e demonstrar que nova tentativa não emite segunda guia.
- Percorrer upload SAP, conciliação, reprocessamento e exportação sem qualquer chamada de geração.

## Leituras necessárias

[Schema de retorno · Geração de DARF como contribuinte (PCONT)](17-schema-darf-pcont.md) · [Pagamentos que extinguem débitos do contribuinte](04-pagamentos.md) · [Recolhimentos como adquirente](05-recolhimentos.md)
