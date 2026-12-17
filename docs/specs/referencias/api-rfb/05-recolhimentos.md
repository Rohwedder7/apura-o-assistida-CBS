# Recolhimentos como adquirente

**Revisão da fonte:** 1.5 · 11/12/2026. **Consulta:** 17/12/2026 (antes: 1.3, 06/12/2026). **Aplicação na harness:** 02B e 04C.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/recolhimentos.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

`POST https://api.receitafederal.gov.br/apuracao-cbs/v2/recolhimentos/{cnpj}` (Produção) · `POST https://api.receitafederal.gov.br/prr-apuracao-cbs/v2/recolhimentos/{cnpj}` (Produção Restrita, 1.5)

Abertura autenticada com CNPJ-base textual de 8 dígitos. No Docker local, enviar `{"urlRetorno":""}` para acompanhar por polling; webhook só com HTTPS (1.4). Cota: 4 aberturas por dia, por credencial e por API, reinício à meia-noite ([guia comum](01-fluxo-assincrono.md)). Em HTTP 201, guardar `tiqueteSolicitacao` e `tEASegundos` (−1 indica estimativa indisponível). Para 400, 401 e 500, os exemplos trazem `codigoErro` e `mensagemErro`. O arquivo fiscal chega por download após a conclusão.

Perspectiva do adquirente que recolheu a CBS do fornecedor. O vetor interno se chama `pagamentos`, apesar da rota de recolhimentos. Cada grupo contém data de arrecadação e documentos RAD de tipo 1. Cada composição informa fornecedor, PA, vencimento, sequencial e valores. A chave do DF-e é opcional no schema; o retorno aceita apuracao vazio.

## Como integrar ao SAP e ao banco

Persistir a perspectiva ADQUIRENTE e a identidade do fornecedor em cada item. Para confrontar, usar o controle SAP de recolhimentos sobre aquisições. Se a chave estiver ausente, aplicar a identidade financeira e explicar o nível de confiança. Uma relação deste RAD com um crédito pode explicar um evento; apropriação e data devem ser confirmadas no feed de créditos.

## Exemplo de conferência

Uma compra aparece com recolhimento de 90,00. A tela do adquirente exibe fornecedor e DARF. Se a empresa também analisar o lado fornecedor em outro escopo autorizado, a visão consolidada deve representar o evento uma única vez ou apresentar as duas perspectivas em totais separados.

## Aceite para o Build

- Rejeitar tipo 2 e composição sem niFornecedor. Aceitar componente sem chaveDFE se o restante atender ao schema.
- Arquivo sem alterações preserva a última visão por fornecedor.
- Manter data de arrecadação separada do PA e do vencimento.

## Leituras necessárias

[Regras comuns das solicitações assíncronas](01-fluxo-assincrono.md) · [Situação da solicitação](06-situacao.md) · [Obtenção do link e download do arquivo](07-download.md) · [FAQ operacional e cobertura dos dados](10-faq.md) · [Schema de retorno · Recolhimentos como adquirente](15-schema-recolhimento.md)
