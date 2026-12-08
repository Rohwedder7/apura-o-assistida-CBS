# Geração de DARF como adquirente (RAD)

**Revisão da fonte:** 1.0 · 13/11/2026. **Consulta:** 06/12/2026. **Aplicação na harness:** 07 opcional.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/gerar-darf-ad.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

`POST https://api.receitafederal.gov.br/apuracao-cbs/v2/rad/{cnpj}`, Bearer, JSON, processamento síncrono. A tabela do path e a instrução de chamada indicam CNPJ de 14 dígitos. O corpo é uma lista com uma entrada por DF-e. Informar chaveDFE e opcaoPagamento. Na opção PAGAMENTO_PARCIAL, valorDarfParcial é obrigatório. Para PAGAMENTO_TOTAL, o manual indica que o valor parcial é ignorado.

## Exemplo sintético de entrada

```json
[{"chaveDFE":"CHAVE-SINTETICA-PARA-SIMULADOR","opcaoPagamento":"PAGAMENTO_PARCIAL","valorDarfParcial":75.25}]
```

Exemplo para um transporte simulado.

## Resultado e tratamento

A data e os valores principal/total acompanham PIX, barras e PDF. A página exibe uma resposta-objeto inclusive ao descrever entrada em lote. Homologar a correlação DF-e/guia e o comportamento para sucesso parcial do lote. Há exemplo de URL com apenas oito dígitos, divergente da instrução de 14; este exemplo não sustenta fallback automático. No sucesso, conferir `cdRetorno=DARF_GERADO`, dados da guia e informações de pagamento. Em erro, a documentação enumera DFE_NAO_ENCONTRADO, VALOR_PARCIAL_SUPERIOR_DFE, CNPJ_NAO_ADQUIRENTE e DADOS_DE_ENTRADA_INVALIDOS. Este último inclui a lista de campos inválidos. Preservar o retorno literal para diagnóstico com acesso controlado.

## Incompatibilidade reproduzida

O exemplo de sucesso e a tabela usam `informacoesPagamento.dataMaximaPagamento`. O schema v1.0.0 exige `informacoesPagamento.dataVencimento` e proíbe campos adicionais no objeto. O teste de validação rejeita o exemplo oficial de sucesso e aceita o exemplo de erro. Registrar a variante recebida e interromper a classificação automática de sucesso até identificar o contrato efetivo. Um erro de validação local depois da chamada pode coexistir com uma emissão remota já realizada.

## Decisão para a aplicação

Habilitar emissão apenas na extensão financeira aprovada. Manter a intenção e seu identificador persistidos antes do POST, separar solicitante e aprovador e proteger PIX, código de barras e link do PDF. Timeout ou retorno inconsistente põe a intenção em verificação manual. A geração da guia não é evidência de arrecadação. Fechar o ciclo com a consulta financeira aplicável.

## Aceite para o Build

- Testar total e parcial, adquirente incompatível, documento ausente e valor superior ao documento. Documentar como serão vinculadas respostas quando houver vários DF-e.
- Simular timeout depois do envio e demonstrar que nova tentativa não emite segunda guia.
- Percorrer upload SAP, conciliação, reprocessamento e exportação sem qualquer chamada de geração.

## Leituras necessárias

[Schema de retorno · Geração de DARF como adquirente (RAD)](16-schema-darf-rad.md) · [Pagamentos que extinguem débitos do contribuinte](04-pagamentos.md) · [Recolhimentos como adquirente](05-recolhimentos.md)
