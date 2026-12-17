# Créditos de CBS por documento e estágio

**Revisão da fonte:** 1.5 · 11/12/2026. **Consulta:** 17/12/2026 (antes: 1.3, 06/12/2026). **Aplicação na harness:** 02B/02C e 04B.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/credito.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

`POST https://api.receitafederal.gov.br/apuracao-cbs/v2/creditos/{cnpj}` (Produção) · `POST https://api.receitafederal.gov.br/prr-apuracao-cbs/v2/creditos/{cnpj}` (Produção Restrita, 1.5)

Abertura autenticada com CNPJ-base textual de 8 dígitos. No Docker local, enviar `{"urlRetorno":""}` para acompanhar por polling; webhook só com HTTPS (1.4). Cota: 4 aberturas por dia, por credencial e por API, reinício à meia-noite ([guia comum](01-fluxo-assincrono.md)). Em HTTP 201, guardar `tiqueteSolicitacao` e `tEASegundos` (−1 indica estimativa indisponível). Para 400, 401 e 500, os exemplos trazem `codigoErro` e `mensagemErro`. O arquivo fiscal chega por download após a conclusão.

Cada PA contém créditos por chave, modelo e origem. A hierarquia distingue apuração, apropriação, utilização e montante ainda disponível. Os objetos `apropriacao`, `utilizacao` e `naoUtilizado` permanecem na estrutura, inclusive com valores zerados. São obrigatórios o apurado e o saldo credor na posição definida no schema.

**Tabela de domínio alterada (1.5, seção 5.1) · adotada ([02G](../../SPEC-02G-contratos-11-12.md)).** O schema foi republicado com a mesma revisão "1.0.0" (sha256 `1cf0d4578584…`): `origem` do crédito passou a 0, 20, 23, 32 e 52 (antes 0, 20–22, 30–32, 50–55); `documento` perdeu 64 e 94 e ganhou 83 e 98. Arquivo novo com código retirado cai em `ARQUIVO_SCHEMA_INCOMPATIVEL`; créditos já gravados com as origens retiradas continuam válidos (banco e fronteira aceitam a união).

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
