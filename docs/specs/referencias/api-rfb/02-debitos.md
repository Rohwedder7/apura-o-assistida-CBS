# Débitos de CBS por documento

**Revisão da fonte:** 1.3 · 13/11/2026. **Consulta:** 06/12/2026. **Aplicação na harness:** 02B/02C e 04A.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/debito.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

`POST https://api.receitafederal.gov.br/apuracao-cbs/v2/debitos/{cnpj}`

Abertura autenticada com CNPJ-base textual de 8 dígitos. No Docker local, enviar `{"urlRetorno":""}` para acompanhar por polling. Em HTTP 201, guardar `tiqueteSolicitacao` e `tEASegundos` (−1 indica estimativa indisponível). Para 400, 401 e 500, os exemplos trazem `codigoErro` e `mensagemErro`. O arquivo fiscal chega por download após a conclusão.

O arquivo agrupa débitos por PA. Cada registro especifica origem, modelo, chave, emissão, registro, atualização e valores CBS. Em `cbs`, `apurado` e `saldoDevedor` permanecem presentes inclusive quando zerados. Os demais valores zerados podem ser omitidos. Um retorno sem alterações elegíveis traz `apuracao: []`.

## Como integrar ao SAP e ao banco

Comparar a coluna SAP de débito de saída com `cbs.apurado`. O saldo devedor exige comparador de saldo aberto no mesmo corte. Expor também excedente por inconsistência de vínculo, parte inexigível, suspensão, antecipação e extinção. Guardar origem como dimensão: devolução ou cancelamento pode compartilhar chave com operação normal. Conservar as três datas e o ponteiro para cada valor. Usar a atualização oficial e o instante de ingestão para reconstruir o que já era conhecido no fechamento.

## Exemplo de conferência

Duas linhas SAP de itens distintos da NF-e somam 60,00 + 40,00. No arquivo, apurado 100,00 e saldoDevedor 70,00. Com agregação N:1 aprovada, o delta de débito é zero. A diferença de 30,00 entre apurado e saldo pertence à análise de composição e exige evidência própria.

## Aceite para o Build

- Confirmar que uma repetição do mesmo item não eleva a soma automaticamente.
- Rejeitar ausência de saldoDevedor, aceitar omissão de extinto e manter a indicação de zero por convenção da fonte.
- Se faltar um documento durante lacuna de cobertura, marcar investigação da coleta.

## Leituras necessárias

[Regras comuns das solicitações assíncronas](01-fluxo-assincrono.md) · [Situação da solicitação](06-situacao.md) · [Obtenção do link e download do arquivo](07-download.md) · [FAQ operacional e cobertura dos dados](10-faq.md) · [Schema de retorno · Débitos de CBS por documento](12-schema-debito.md)
