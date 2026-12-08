# SPEC 01B · Executar jobs recuperáveis

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Fila durável compartilhada por importação, sincronização e cálculo.

**Entrada.** [01A · Versionar fontes e definir o escopo de dados](SPEC-01A-persistencia.md).

**Rastreabilidade.** RF-04, RF-05, RF-12. Cenários associados: AT-04, AT-06, AT-07. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/persistence/src/index.ts, apps/api/cbs, compose.yaml.

## Implementação

1. Definir intenção, chave idempotente, lease com expiração, progresso e estado terminal.
2. Reservar trabalho por operação atômica no banco. O worker confirma cada etapa antes de avançar.
3. Expor erro público com correlationId e reter o contexto técnico em log saneado.

## Contrato desta entrega

Entrada: tipo de job, escopo, payload canônico e Idempotency-Key. Uma chave repetida com payload divergente gera conflito. A promoção requer lease vigente e versão esperada, inclusive se um worker antigo retornar atrasado.

## Critérios de aceite

- [x] Duas instâncias disputam o mesmo job; apenas uma publica. *Evidência de software (2026-12-04): `apps/persistence/test/jobs.db.test.mjs`, casos A1, A2 e "dois workers promovendo ao mesmo tempo", contra PostgreSQL real; não é aprovação fiscal.*
- [x] Interromper o worker depois de gravar staging e antes da promoção. Após expirar o lease, o sucessor conclui uma única promoção verificável. *Evidência de software (2026-12-04): caso A4 em `apps/persistence/test/jobs.db.test.mjs`, com expiração simulada no banco; não é aprovação fiscal.*

## Passagem para a próxima etapa

Contrato de claim, renovação, retomada e promoção que as duas trilhas de ingestão podem reutilizar.

**Próximas entregas que usam este resultado.** [02A · Abrir consultas e acompanhar o tíquete](SPEC-02A-consulta-rfb.md) · [03A · Ler, mapear e pré-validar CSV e Excel](SPEC-03A-leitura-sap.md).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
