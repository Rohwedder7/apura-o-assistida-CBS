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

- [x] Duas edições com a mesma revisão não se sobrescrevem.
- [x] Revisão de B conserva +0,10. Após novo lote, a consulta do run fechado ainda devolve o resultado original. Um relatório parcial continua identificável.

O critério 2 foi aceito pelo Fiscal em 2026-12-30, com base no percurso feito pela sessão sobre o caso A–E sintético e nos testes. Só execução com cobertura injetada pode ser fechada: dados gravados não fecham enquanto a abrangência do SAP não for comprovada, e a permanência de um run gravado fechado após lote novo não foi demonstrada.

## Andamento (para retomada)

- **04D-1 (2026-12-29).** Tratativa de um resultado em `/execucoes`: situação, motivo e referência de evidência, com histórico imutável e revisão esperada ([ADR 022](../decisions/022-tratativas.md)). Migration `202612290001_tratativa`, aditiva, e `rollback-0026.sql`, que aborta se houver registro. Resultados no [STATE](../memory/STATE.md). O Fiscal aceitou o percurso em 2026-12-29 e o primeiro critério está marcado. O segundo está só em parte: o valor calculado não muda, mas não há fechamento de run nem identificação de relatório parcial. AT-13 ficou para a 04D-2.
- **04D-2 (2026-12-29).** Proposta com justificativa e evidência, aceite por outra pessoa com Operação concedida e reabertura ([adendo do ADR 022](../decisions/022-tratativas.md)). Migration `202612290002_tratativa_decisao`, sem coluna nova, e `rollback-0027.sql`, que aborta se houver proposta, aceite ou reabertura. AT-13 implementado, com dados sintéticos. O Fiscal declarou a fatia aprovada em 2026-12-29, sem percurso registrado no `cbs-local`. Na mesma data, a pedido dele, a sessão conferiu a tela no Chromium, com duas contas sintéticas em ambiente descartável (registro, proposta, aceite, reabertura, conflito e larguras de 1440, 768 e 390 px). Teclado, leitor de tela, perfil Leitura e o aviso de valores diferentes não foram conferidos na tela. Nenhum critério novo foi marcado.
- **04D-3 (2026-12-29).** Fechamento de uma execução em `/execucoes`, com bloqueio por cobertura e pendências, ressalvas congeladas e selo de relatório parcial ([ADR 023](../decisions/023-fechamento.md)). Migration `202612290003_fechamento_execucao`, aditiva, e `rollback-0028.sql`, que aborta se houver fechamento. AT-14 em parte: o fechamento não muda depois de nova execução, mas não há comparação com a execução sucessora. O Fiscal aceitou o segundo critério em 2026-12-30, com base no percurso da sessão. Resultados no [STATE](../memory/STATE.md).
- **Falta nesta SPEC.** Responsável; run sucessor com os achados que mudaram; fila de tratativas; relatório parcial e fechamento nos relatórios e exportações.

## Passagem para a próxima etapa

API de casos e revisão alimenta a fila e o dossiê; outras métricas entram conforme forem aprovadas.

**Próximas entregas que usam este resultado.** [05B · Completar a mesa fiscal e exportar evidências](SPEC-05B-dossie.md).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
