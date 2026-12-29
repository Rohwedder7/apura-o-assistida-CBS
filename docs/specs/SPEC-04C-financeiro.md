# SPEC 04C · Conciliar pagamentos e recolhimentos por composição

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Visão financeira por DARF, sequencial e perspectiva RAD/PCONT.

**Entrada.** [04A · Conciliar débito de saída até o documento](SPEC-04A-motor-debitos.md).

**Rastreabilidade.** RF-09, RF-10. Cenários associados: AT-12. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/api/cbs, apps/persistence, fixtures/.

## Implementação

1. Preservar feed, raiz, PA, tipo, número DARF e sequencial. Guardar principal, multa, juros e total por composição.
2. Vincular contraparte e DF-e apenas quando disponíveis e semanticamente válidos. Diferenciar fornecedor e adquirente.
3. Marcar como não comparável o componente para o qual o SAP não disponibiliza extrato equivalente.

## Contrato desta entrega

Os arquivos de pagamentos e recolhimentos incluem composições. Identificar a perspectiva pelo recurso de origem, mesmo quando a coleção interna se chama pagamentos. O detalhe precisa indicar de qual lote veio cada valor e em qual agrupamento aquele valor participa.

## Contrato da Receita (api-rfb)

Fontes: [pagamentos](referencias/api-rfb/04-pagamentos.md), [recolhimentos](referencias/api-rfb/05-recolhimentos.md) e schemas [14](referencias/api-rfb/14-schema-pagamento.md) e [15](referencias/api-rfb/15-schema-recolhimento.md). Hierarquia: `apuracao[].dataArrecadacao` → `pagamentos[]` → `composicao[]`.

| | Pagamentos RAD (tipo 1) | Pagamentos PCONT (tipo 2) | Recolhimentos (só tipo 1) |
| --- | --- | --- | --- |
| No cabeçalho | `niAdquirente` (14 dígitos) | `niContribuinte` (14 dígitos) | — |
| Na composição | `niContribuinte` e `chaveDFE` opcionais | sem `chaveDFE` | `niFornecedor` obrigatório, `chaveDFE` opcional |
| `vencimento` | date-time | date | date |

Toda composição traz `sequencial` (1 a 99999999), `pa` (`MM/AAAA`), `vencimento`, `principal`, `multa`, `juros` e `total`. O arquivo não tem data de atualização por item. A perspectiva vem do recurso consultado.

## Critérios de aceite

- [x] Um DARF com dois sequenciais gera duas composições rastreáveis.
- [x] Um RAD observado nas duas perspectivas não duplica o total de uma visão; PCONT sem chave de DF-e continua investigável por identidade financeira.
- [x] No formato oficial ([pagamentos](referencias/api-rfb/04-pagamentos.md), [recolhimentos](referencias/api-rfb/05-recolhimentos.md)), o tipo discrimina RAD (1) e PCONT (2). Em pagamentos, o vencimento é date-time no RAD e date no PCONT; em recolhimentos é date. `numeroDARF` tem 17 dígitos em texto. `principal`, `multa`, `juros` e `total` são obrigatórios na composição. Recolhimento rejeita tipo 2 e composição sem `niFornecedor`, e o vetor interno se chama `pagamentos`.

Os três critérios foram aceitos pelo Fiscal em 2026-12-29: os dois primeiros pelo percurso na visão Caixa de `/relatorios` com dados sintéticos, o terceiro pela evidência dos testes. "Visão" é cada perspectiva (pagamentos ou recolhimentos), sem total consolidado. DARF, sequencial, PA e perspectiva aparecem na tela; lote e origem, só em `fatos-rfb`. Continuam sem entrega: a marca "não comparável" para componente sem extrato SAP (item 3 da implementação), o lote na linha da Caixa e a validação do vínculo com DF-e.

## Passagem para a próxima etapa

Projeção financeira com composição e perspectiva e regras de totalização para tela e dossiê.

**Próximas entregas que usam este resultado.** [05B · Completar a mesa fiscal e exportar evidências](SPEC-05B-dossie.md).

**Consultar ao implementar.** [Contrato federal, schemas e cobertura](referencias/api-rfb/00-indice.md) · [Testes e gates](referencias/aceite-e-operacao.md)
