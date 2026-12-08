# Créditos de CBS por documento e estágio

**Revisão da fonte:** 1.3 · 13/11/2026. **Consulta:** 06/12/2026. **Aplicação na harness:** 02B/02C e 04B.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/credito.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

`POST https://api.receitafederal.gov.br/apuracao-cbs/v2/creditos/{cnpj}`

Abertura autenticada com CNPJ-base textual de 8 dígitos. No Docker local, enviar `{"urlRetorno":""}` para acompanhar por polling. Em HTTP 201, guardar `tiqueteSolicitacao` e `tEASegundos` (−1 indica estimativa indisponível). Para 400, 401 e 500, os exemplos trazem `codigoErro` e `mensagemErro`. O arquivo fiscal chega por download após a conclusão.

Cada PA contém créditos por chave, modelo e origem. A hierarquia distingue apuração, apropriação, utilização e montante ainda disponível. Os objetos `apropriacao`, `utilizacao` e `naoUtilizado` permanecem na estrutura, inclusive com valores zerados. São obrigatórios o apurado e o saldo credor na posição definida no schema.

## Como integrar ao SAP e ao banco

Mapear crédito de entrada em grandezas independentes: apurado na nota, apropriado, a apropriar, utilizado, saldo e pedido de ressarcimento. Preservar também valores suspensos, prescritos, inapropriáveis, inutilizáveis, restabelecidos e excedentes. Uma coluna ausente no SAP mantém a métrica sem comparador. Registrar a regra de omissão de zeros do arquivo federal somente após validar o objeto. Usar Decimal no parsing e string decimal no DTO enviado ao React.

## Exemplo de conferência

Entrada com 100,00 apurados, 60,00 apropriados, 20,00 utilizados e saldo oficial de 40,00. A planilha possui apurado 100,00 e apropriado 58,00. Resultados: apurado conciliado, apropriação com delta SAP − Receita de −2,00, demais estágios sem comparador interno.

## Aceite para o Build

- Manter os quatro valores em métricas distintas, inclusive se compartilham a mesma nota.
- Com saldoCredor zero presente, aceitar objetos monetários com opcionais omitidos. Com objeto naoUtilizado ausente, isolar o lote.
- Uma atualização posterior deve preservar a apropriação conhecida na versão anterior.

## Leituras necessárias

[Regras comuns das solicitações assíncronas](01-fluxo-assincrono.md) · [Situação da solicitação](06-situacao.md) · [Obtenção do link e download do arquivo](07-download.md) · [FAQ operacional e cobertura dos dados](10-faq.md) · [Schema de retorno · Créditos de CBS por documento e estágio](13-schema-credito.md)
