# Schema de retorno · Créditos de CBS por documento e estágio

**Revisão da fonte:** Draft 2020-12 · versão 1.0.0 informada pela página. **Consulta:** 17/12/2026 (página 1.5; schema republicado com a mesma revisão, sha256 `1cf0d4578584…`, `schemaVersion` `rfb-1.0.0.1cf0d4578584`; antes 06/12/2026). **Aplicação na harness:** 02B e 04B.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/schemas/credito-retorno.schema.json) · [Índice do pacote](00-indice.md)

## Objeto validado

O documento oficial define `CreditoRetorno`. Valida o JSON UTF-8 obtido na URL assinada. A resposta HTTP 201 que abre a consulta tem outro formato. Apropriação, utilização e não utilizado formam objetos aninhados obrigatórios. O ramo final distingue saldo disponível e pedido de ressarcimento. Validar primeiro a estrutura e só então materializar zeros opcionais conforme a regra publicada do recurso.

## Dicionário técnico

A obrigatoriedade é relativa ao pai e à variante selecionada. `[]` indica o item de uma lista. Objeto fechado rejeita propriedades desconhecidas. Ativar verificação de format. Um campo opcional omitido é diferente de enviar null.

| Variante | Caminho no JSON | Tipo | Obrigatório no pai | Restrição |
| --- | --- | --- | --- | --- |
| comum | `tiqueteSolicitacao` | string | sim | compr. mín. 1 |
| comum | `ni` | string | sim | padrão `^\d{8}$` |
| comum | `niConsumidor` | string | sim | padrão `^(\d{11}\|\d{14})$` |
| comum | `geradoEm` | string | sim | formato date-time |
| comum | `apuracao` | array | sim | — |
| comum | `apuracao[]` | object | item | objeto fechado |
| comum | `apuracao[].pa` | string | sim | padrão `^(0[1-9]\|1[0-2])\/\d{4}$` |
| comum | `apuracao[].creditos` | array | sim | mín. itens 1 |
| comum | `apuracao[].creditos[]` | object | item | objeto fechado |
| comum | `apuracao[].creditos[].origem` | integer | sim | valores 0, 20, 23, 32, 52 (1.5) |
| comum | `apuracao[].creditos[].documento` | integer | sim | valores 55, 57, 62, 63, 65, 66, 67, 83, 91, 92, 93, 97, 98 (1.5) |
| comum | `apuracao[].creditos[].chave` | string | sim | compr. mín. 1, compr. máx. 100 |
| comum | `apuracao[].creditos[].emissao` | string | sim | formato date-time |
| comum | `apuracao[].creditos[].registro` | string | sim | formato date-time |
| comum | `apuracao[].creditos[].atualizacao` | string | sim | formato date-time |
| comum | `apuracao[].creditos[].cbs` | object | sim | objeto fechado |
| comum | `apuracao[].creditos[].cbs.excedente` | number | não | múltiplo de 0.01 |
| comum | `apuracao[].creditos[].cbs.apurado` | number | sim | múltiplo de 0.01 |
| comum | `apuracao[].creditos[].cbs.apropriacao` | object | sim | objeto fechado |
| comum | `apuracao[].creditos[].cbs.apropriacao.inapropriavel` | number | não | múltiplo de 0.01 |
| comum | `apuracao[].creditos[].cbs.apropriacao.suspenso` | number | não | múltiplo de 0.01 |
| comum | `apuracao[].creditos[].cbs.apropriacao.prescrito` | number | não | múltiplo de 0.01 |
| comum | `apuracao[].creditos[].cbs.apropriacao.aApropriar` | number | não | múltiplo de 0.01 |
| comum | `apuracao[].creditos[].cbs.apropriacao.apropriado` | number | não | múltiplo de 0.01 |
| comum | `apuracao[].creditos[].cbs.apropriacao.utilizacao` | object | sim | objeto fechado |
| comum | `apuracao[].creditos[].cbs.apropriacao.utilizacao.inutilizavel` | number | não | múltiplo de 0.01 |
| comum | `apuracao[].creditos[].cbs.apropriacao.utilizacao.utilizado` | number | não | múltiplo de 0.01 |
| comum | `apuracao[].creditos[].cbs.apropriacao.utilizacao.restabelecido` | number | não | múltiplo de 0.01 |
| comum | `apuracao[].creditos[].cbs.apropriacao.utilizacao.naoUtilizado` | object | sim | objeto fechado |
| comum | `apuracao[].creditos[].cbs.apropriacao.utilizacao.naoUtilizado.saldoCredor` | number | sim | múltiplo de 0.01 |
| comum | `apuracao[].creditos[].cbs.apropriacao.utilizacao.naoUtilizado.pedidoRessarcimento` | number | não | múltiplo de 0.01 |


## Dicionários oficiais de origem e modelo

Origens do crédito (1.5): 0 normal; 20 devolução por PCONT; 23 devolução por recusa total por PCONT; 32 cancelamento PCONT; 52 devolução do perecimento CIF por PCONT. Retiradas na 1.5: 21, 22, 30, 31, 50, 51, 53, 54 e 55. Tipos de documento (1.5): 55 NF-e, 57 CT-e, 62 NFCom, 63 BP-e, 65 NFC-e, 66 NF3-e, 67 CT-e OS, 83 BP-e TA (transporte aéreo), 91 NFS-e, 92 NFS-e Via, 93 BP-e TM, 97 CT-e simplificado e 98 PUC (pedido de utilização de crédito de PIS/Cofins para compensação da CBS). Retirados na 1.5: 64 GTV-e e 94 DeRE. Persistir o código original e manter o dicionário versionado.

**Tabela anterior (schema `b7e342c316e7`/`e5520bbdb1ea`, consulta de 06/12/2026).** Origens de débito/crédito: 0 normal; 20–22 devolução por PCONT, RAD e crédito, respectivamente; 30–32 cancelamento de crédito, RAD e PCONT; 50–51 perecimento FOB e CIF; 52–54 devolução do perecimento CIF por PCONT, RAD e crédito; 55 nota de crédito por multa/juros. Modelos: 55 NF-e, 57 CT-e, 62 NFCom, 63 BP-e, 64 GTV-e, 65 NFC-e, 66 NF3-e, 67 CT-e OS, 91 NFS-e, 92 NFS-e Via, 93 BP-e TM, 94 DeRE e 97 CT-e simplificado.

**Histórico e lacuna.** O banco e a fronteira aceitam a união das duas tabelas para que os fatos já gravados continuem válidos; arquivos novos só passam pelo schema vigente. A descrição do código de origem 55 mudou entre as tabelas (antes "nota de crédito por multa/juros"; na 1.5, devolução de perecimento CIF por apropriado na criação): o código é persistido sem descrição, e o lote (`schemaVersion`) indica qual tabela valia ([SPEC 02G](../../SPEC-02G-contratos-11-12.md)).

## Validação documental realizada

O exemplo publicado de arquivo final passou pelo validador Draft 2020-12 com verificação de formatos e JSON lido em decimal exato.

## Orientação para a persistência

Validar o bruto antes de alterar o modelo Prisma. Para reprodução, gravar hash do artefato, revisão do schema, instante e resultado de validação, com erro por caminho. Preservar os números fiscais em Decimal no Python e NUMERIC no PostgreSQL. Diante de contrato incompatível, manter a última visão íntegra e expor o lote pendente de análise.

## Aceite para o Build

- Manter saldoCredor=0 e remover os campos opcionais de valor: a estrutura continua válida.
- Mover saldoCredor para cbs viola tanto a hierarquia obrigatória quanto a regra de campos extras.
- 02G: origem 23 e documento 83 passam; origem 21, 30 ou 55 recusadas na entrada; fato antigo com essas origens continua válido no banco.

## Leituras necessárias

[Créditos de CBS por documento e estágio](03-creditos.md) · [Índice da documentação e roteiro da harness](00-indice.md)
