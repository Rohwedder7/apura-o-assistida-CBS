# SPEC 03B · Confirmar, corrigir e substituir lote SAP

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Lote SAP confirmado com totais, abrangência e origem de cada fato.

**Entrada.** [03A · Ler, mapear e pré-validar CSV e Excel](SPEC-03A-leitura-sap.md).

**Rastreabilidade.** RF-03, RF-04, RF-06, RF-12. Cenários associados: AT-02, AT-04, AT-21. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/api/cbs, apps/persistence/src/index.ts, apps/web/src.

## Implementação

1. Comparar manifesto do arquivo com a prévia e guardar controles declarados pelo operador antes de confirmar.
2. Diferenciar nova versão integral e complemento disjunto; recortes sobrepostos sem regra exigem revisão.
3. Registrar a referência estável a arquivo, aba, linha e item. Vincular lote corrigido ao anterior.

## Contrato desta entrega

POST /api/v1/importacoes/{id}/confirmacoes recebe versão da prévia e chave idempotente. Retorna o lote promovido; dados inválidos geram 422 e versão vencida gera 409. Escopo, layout e hash identificam o conteúdo reaproveitável.

Decisão desta fatia ([ADR 010](../decisions/010-promocao-sap.md)): o corpo é estrito, `{versaoPrevia, baseVersao, modo, controles, abrangencia}`, com `Idempotency-Key` no cabeçalho. `versaoPrevia` vem da prévia (`stagingSha256`), e `baseVersao` é a `versaoAtual` de `GET /api/v1/lotes-sap` ou `null` na primeira versão. `modo` é `SUBSTITUI` (substitui as competências declaradas) ou `COMPLEMENTA` (acrescenta fatos disjuntos por documento, PA e métrica). Os controles têm de ser exatamente os da prévia (linhas aptas e totais por competência e métrica). O mesmo arquivo com outro mapeamento é recusado (`409 BRUTO_JA_PROMOVIDO`); a correção usa um novo arquivo, que vira versão nova ligada à anterior. A abrangência declarada não é verificada, então a cobertura SAP nunca é COMPLETA. Layout sintético `sap-sint-1`; layout real e aprovação fiscal continuam PENDENTES. Nenhuma UI foi implementada nesta fatia.

## Critérios de aceite

- [x] Duplo clique ou POST simultâneo gera uma única promoção. *Evidência de software (AT-04, layout sintético): `sap-promocao.db.test.mjs` (PostgreSQL real, confirmações simultâneas e replay), `sapLots.validation.test.mjs` e `test_confirmacoes_api.py`; não é aceite fiscal.*
- [x] Correção altera o total do novo lote e permite recuperar o antigo. Filiais parciais mantêm marca de cobertura mesmo quando o lote é válido. *Evidência de software (AT-04): `sap-promocao.db.test.mjs` (versão 2 ligada à 1, versão 1 e fatos recuperáveis, evidência SAP com filiais parciais), `test_confirmacoes_api.py` e `test_coverage_sap.py` (`PARCIAL/FILIAIS_PARCIAIS`).*

## Passagem para a próxima etapa

Manifesto SAP e fatos versionados que o motor pode selecionar em um corte.

**Próximas entregas que usam este resultado.** [04A · Conciliar débito de saída até o documento](SPEC-04A-motor-debitos.md).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
