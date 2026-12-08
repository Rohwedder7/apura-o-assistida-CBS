# SPEC 04D · Tratar divergências e revisar o período

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Fluxo de tratativas com revisão, fechamento por escopo e comparação de versões.

**Entrada.** [04A · Conciliar débito de saída até o documento](SPEC-04A-motor-debitos.md).

**Rastreabilidade.** RF-06, RF-10, RF-11, RF-12, RF-13. Cenários associados: AT-08, AT-13, AT-14. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/api/cbs, apps/persistence, contratos de casos e revisão.

## Implementação

1. Separar status calculado do status da tratativa. Registrar motivo, responsável, evidência, revisão esperada e evento imutável.
2. Bloquear fechamento completo se a cobertura for insuficiente. Aceite com ressalva identifica revisor, justificativa e valor original.
3. Vincular atualização posterior a um run sucessor e explicitar quais achados mudaram.

## Contrato desta entrega

POST /api/v1/casos/{id}/eventos leva a revisão esperada. POST /api/v1/conciliacoes/{id}/revisoes registra a decisão sobre aquele run. Recuperar caso, histórico e evidências de cada versão para leitura pela interface. Estado da decisão e status do cálculo têm campos próprios.

## Critérios de aceite

- [ ] Duas edições com a mesma revisão não se sobrescrevem.
- [ ] Revisão de B conserva +0,10. Após novo lote, a consulta do run fechado ainda devolve o resultado original. Um relatório parcial continua identificável.

## Passagem para a próxima etapa

API de casos e revisão alimenta a fila e o dossiê; outras métricas entram conforme forem aprovadas.

**Próximas entregas que usam este resultado.** [05B · Completar a mesa fiscal e exportar evidências](SPEC-05B-dossie.md).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
