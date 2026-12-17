# Débitos de CBS por documento

**Revisão da fonte:** 1.5 · 11/12/2026. **Consulta:** 17/12/2026 (antes: 1.3, 06/12/2026). **Aplicação na harness:** 02B/02C e 04A.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/debito.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

`POST https://api.receitafederal.gov.br/apuracao-cbs/v2/debitos/{cnpj}` (Produção) · `POST https://api.receitafederal.gov.br/prr-apuracao-cbs/v2/debitos/{cnpj}` (Produção Restrita, 1.5)

Abertura autenticada com CNPJ-base textual de 8 dígitos. No Docker local, enviar `{"urlRetorno":""}` para acompanhar por polling; webhook só com HTTPS (1.4). Cota: 4 aberturas por dia, por credencial e por API, reinício à meia-noite ([guia comum](01-fluxo-assincrono.md)). Em HTTP 201, guardar `tiqueteSolicitacao` e `tEASegundos` (−1 indica estimativa indisponível). Para 400, 401 e 500, os exemplos trazem `codigoErro` e `mensagemErro`. O arquivo fiscal chega por download após a conclusão.

O arquivo agrupa débitos por PA. Cada registro especifica origem, modelo, chave, emissão, registro, atualização e valores CBS. Em `cbs`, `apurado` e `saldoDevedor` permanecem presentes inclusive quando zerados. Os demais valores zerados podem ser omitidos. Um retorno sem alterações elegíveis traz `apuracao: []`.

**Tabela de domínio alterada (1.5, seção 5.1) · adotada ([02G](../../SPEC-02G-contratos-11-12.md)).** O schema foi republicado com a mesma revisão "1.0.0" (sha256 `29bcfeed8a68…`): `origem` ganhou 23–29, 33, 34 e 56; `documento` perdeu 64 e 94 e ganhou 83 e 98. Arquivo novo com código retirado cai em `ARQUIVO_SCHEMA_INCOMPATIVEL`; fatos já gravados continuam válidos (banco e fronteira aceitam a união). A descrição da origem 55 mudou entre as tabelas ([schema](12-schema-debito.md)).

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
