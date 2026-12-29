# SPEC 04B · Separar créditos por estágio

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Comparadores independentes de apuração, apropriação, utilização e saldo.

**Entrada.** [04A · Conciliar débito de saída até o documento](SPEC-04A-motor-debitos.md).

**Rastreabilidade.** RF-08, RF-10. Cenários associados: AT-11, AT-21. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/api/cbs, apps/persistence, fixtures/.

## Implementação

1. Projetar campos do retorno segundo a tabela de caminhos oficiais de crédito.
2. Ligar cada estágio apenas à coluna SAP de mesmo conceito e corte. Manter métrica sem comparador visível.
3. Identificar regra aplicada e evitar que estágios do mesmo crédito sejam somados no total.

## Contrato desta entrega

Cada fato carrega métrica e caminho de origem. Na resposta de crédito, apurado vem de cbs.apurado e apropriado vem de cbs.apropriacao.apropriado. O contrato de referência lista os caminhos de utilização e saldo. Ausência da coluna SAP e valor SAP zero conduzem a resultados distintos.

## Contrato da Receita (api-rfb)

Fontes: [créditos](referencias/api-rfb/03-creditos.md) e [schema](referencias/api-rfb/13-schema-credito.md). Caminhos relativos a `cbs`; os objetos `apropriacao`, `utilizacao` e `naoUtilizado` são obrigatórios, assim como `apurado` e `saldoCredor`.

| Caminho | Métrica |
| --- | --- |
| `apurado` (obrigatório), `excedente` | `CREDITO_APURADO`, `CREDITO_EXCEDENTE` |
| `apropriacao.aApropriar`, `apropriado` | `CREDITO_A_APROPRIAR`, `CREDITO_APROPRIADO` |
| `apropriacao.inapropriavel`, `suspenso`, `prescrito` | `CREDITO_INAPROPRIAVEL`, `CREDITO_SUSPENSO`, `CREDITO_PRESCRITO` |
| `apropriacao.utilizacao.utilizado`, `inutilizavel`, `restabelecido` | `CREDITO_UTILIZADO`, `CREDITO_INUTILIZAVEL`, `CREDITO_RESTABELECIDO` |
| `apropriacao.utilizacao.naoUtilizado.saldoCredor` (obrigatório), `pedidoRessarcimento` | `CREDITO_SALDO`, `CREDITO_PEDIDO_RESSARCIMENTO` |

A identidade usa `origem`, `documento` e `chave` (1 a 100 caracteres), com os mesmos dicionários do débito.

## Critérios de aceite

- [x] Com 100 apurados, 60 apropriados, 20 utilizados e saldo oficial de 40, um SAP contendo só 100 apurados concilia apenas essa métrica.
- [x] Adicionar 58 apropriados gera −2,00 nessa comparação. O saldo continua vindo do retorno oficial.
- [x] No formato oficial ([crédito](referencias/api-rfb/03-creditos.md), [schema](referencias/api-rfb/13-schema-credito.md)), `naoUtilizado` ausente isola o lote, e `saldoCredor` zero presente é aceito com os demais opcionais omitidos. Uma atualização posterior preserva a apropriação conhecida na versão anterior.

Os três critérios foram aceitos pelo Fiscal em 2026-12-29: os dois primeiros pelo percurso em `/relatorios` com dados sintéticos, o terceiro pela evidência dos testes. A atualização posterior preserva a apropriação no histórico consultável por corte; se a nova versão omite o campo, vale 0,00 no corte atual. Métricas habilitadas: `CREDITO_APURADO` e `CREDITO_APROPRIADO`, por documento, com coluna SAP sintética. Utilização e saldo não têm comparador e não há execução gravada de crédito. A versão da regra por comparação (item 3 da implementação) não está na resposta.

## Passagem para a próxima etapa

Lista de métricas habilitadas, comparadores SAP aprovados ou sintéticos e cenários de ausência.

**Próximas entregas que usam este resultado.** [05B · Completar a mesa fiscal e exportar evidências](SPEC-05B-dossie.md).

**Consultar ao implementar.** [Contrato federal, schemas e cobertura](referencias/api-rfb/00-indice.md) · [Testes e gates](referencias/aceite-e-operacao.md)
