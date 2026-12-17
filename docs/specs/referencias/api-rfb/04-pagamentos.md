# Pagamentos que extinguem débitos do contribuinte

**Revisão da fonte:** 1.5 · 11/12/2026. **Consulta:** 17/12/2026 (antes: 1.3, 06/12/2026). **Aplicação na harness:** 02B e 04C.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/pagamentos.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

`POST https://api.receitafederal.gov.br/apuracao-cbs/v2/pagamentos/{cnpj}` (Produção) · `POST https://api.receitafederal.gov.br/prr-apuracao-cbs/v2/pagamentos/{cnpj}` (Produção Restrita, 1.5)

Abertura autenticada com CNPJ-base textual de 8 dígitos. No Docker local, enviar `{"urlRetorno":""}` para acompanhar por polling; webhook só com HTTPS (1.4). Cota: 4 aberturas por dia, por credencial e por API, reinício à meia-noite ([guia comum](01-fluxo-assincrono.md)). Em HTTP 201, guardar `tiqueteSolicitacao` e `tEASegundos` (−1 indica estimativa indisponível). Para 400, 401 e 500, os exemplos trazem `codigoErro` e `mensagemErro`. O arquivo fiscal chega por download após a conclusão.

O feed mostra valores que extinguem débitos da empresa consultada. A hierarquia é dia de arrecadação → pagamentos → composição por sequencial e PA. Tipo 1 representa RAD, tipo 2 representa PCONT. No cabeçalho RAD aparece o adquirente; no PCONT aparece o contribuinte. No RAD a composição pode conter chaveDFE e niContribuinte.

## Como integrar ao SAP e ao banco

No extrato SAP financeiro, buscar DARF como texto de 17 dígitos, tipo, sequencial, PA, matriz e perspectiva. Preservar principal, multa, juros e total separadamente. Somar os totais das composições uma vez. Um extrato SAP exclusivamente por nota não sustenta todo confronto PCONT. Persistir vigência por lote/hash quando não houver data de atualização individual. No schema, vencimento RAD usa date-time e PCONT usa date.

## Exemplo de conferência

Um DARF PCONT com dois sequenciais de 70,00 e 30,00 forma 100,00. Se o SAP só informar 100,00 no cabeçalho, mostrar a composição e aceitar o confronto agregado apenas por regra homologada. Continuar exibindo cada PA individual.

## Aceite para o Build

- Processar RAD e PCONT sintéticos pela mesma entrada, validando cada ramo do schema.
- PCONT sem chave de DF-e segue pela trilha financeira. Conservar os zeros de multa e juros exigidos na composição.
- Reprocessar o mesmo lote e comparar os totais por rubrica sem duplicação.

## Leituras necessárias

[Regras comuns das solicitações assíncronas](01-fluxo-assincrono.md) · [Situação da solicitação](06-situacao.md) · [Obtenção do link e download do arquivo](07-download.md) · [FAQ operacional e cobertura dos dados](10-faq.md) · [Schema de retorno · Pagamentos que extinguem débitos do contribuinte](14-schema-pagamento.md)
