# SPEC 04A · Conciliar débito de saída até o documento

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Primeiro run auditável de comparação documental.

**Entrada.** [02C · Reconstruir histórico e declarar cobertura](SPEC-02C-cobertura.md) · [03B · Confirmar, corrigir e substituir lote SAP](SPEC-03B-promocao-sap.md).

**Rastreabilidade.** RF-06, RF-07, RF-10, RF-12. Cenários associados: AT-09, AT-10, AT-14, AT-21. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/api/cbs/reconcile.py, apps/api/tests, apps/persistence.

## Implementação

1. Fixar escopo, corte, layout e versão da regra. Fazer full outer join por chave fiscal, natureza, PA, modelo, origem e métrica no escopo.
2. Agregar apenas itens distintos com regra N:1 aprovada. Classificar igualdade, diferença, lado único, ambiguidade e cobertura pendente.
3. Publicar atomicamente resumo e evidências. Calcular delta SAP menos RFB com Decimal e manter ausência como null.

## Contrato desta entrega

POST /api/v1/conciliacoes cria execução. GET /api/v1/conciliacoes/{id}/resultados pagina por ordem estável. GET /api/v1/resultados/{id} expõe a linha SAP e o ponteiro JSON. POST /api/v1/conciliacoes/dados-gravados (04A-2b.1) concilia os fatos já gravados no corte e o detalhe desse run traz lote, aba, linha e `sourcePointer`, com `rastreabilidade = PONTEIRO_PERSISTIDO` (ADR 012, adendo). Lacunas: só `DEBITO_APURADO` e só `demo`, com premissas provisórias NAO_APROVADA; o run sintético segue com `ITEM_ID_INJETADO`; a tela `/execucoes` cria o run de dados gravados (04A-2b.3), o abre pelo endereço (04A-2b.2) e lista os runs gravados de uma raiz e PA, para reabri-los (04A-2b.4, `GET /api/v1/conciliacoes`); não há busca nem filtro por tipo ou data. A soma dos deltas dos pares e dos valores unilaterais com seus respectivos sinais reconstrói a diferença dos totais elegíveis.

**Dicionários oficiais (06/12/2026).** No arquivo de débitos, `documento` é o modelo fiscal (55 NF-e, 57 CT-e, 62 NFCom, 63 BP-e, 64 GTV-e, 65 NFC-e, 66 NF3-e, 67 CT-e OS, 91 NFS-e, 92 NFS-e Via, 93 BP-e TM, 94 DeRE, 97 CT-e simplificado). `origem` é 0 normal, 20–22 devolução por PCONT, RAD e crédito, 30–32 cancelamento de crédito, RAD e PCONT, 50–51 perecimento FOB e CIF, 52–54 devolução do perecimento CIF e 55 nota de crédito por multa ou juros ([schema de débito](referencias/api-rfb/12-schema-debito.md)). O dicionário deixa de ser pendência. Continuam com o Fiscal quais origens entram na comparação e o sinal das origens de devolução e cancelamento. Os valores `apurado` e `saldoDevedor` são métricas distintas.

## Contrato da Receita (api-rfb)

Fontes: [débitos](referencias/api-rfb/02-debitos.md) e [schema](referencias/api-rfb/12-schema-debito.md).

| Campo em `cbs` | Obrigatório | Métrica |
| --- | --- | --- |
| `apurado` | sim | `DEBITO_APURADO`: comparador do débito de saída do SAP |
| `saldoDevedor` | sim | `DEBITO_SALDO`: exige saldo aberto do SAP no mesmo corte |
| `extinto` | não | `DEBITO_EXTINTO` |
| `excedente`, `inexigivel`, `suspenso`, `pgtoAntecipado` | não | `DEBITO_EXCEDENTE`, `DEBITO_INEXIGIVEL`, `DEBITO_SUSPENSO`, `DEBITO_PGTO_ANTECIPADO`: exibir, sem soma implícita |

- Opcional omitido equivale a zero por convenção da fonte e deve continuar indicado como tal.
- `origem` é dimensão: devolução ou cancelamento pode repetir a chave de uma operação normal.
- Conservar `emissao`, `registro` e `atualizacao` e o ponteiro de cada valor.
- `chave` tem de 1 a 100 caracteres. Na conciliação dos dados gravados, documento fora de 44 dígitos fica `NAO_COMPARAVEL` (`CHAVE_FORA_DO_FORMATO_44`), fora dos totais da comparação e com o valor no grupo (04A-2b.5, ADR 012); só o registro sem chave recusa a execução. Lacuna: o POST sintético e o SAP seguem só com 44 dígitos, e a tela não mostra a soma desses valores.

## Critérios de aceite

- [x] Caso A–E: cinco grupos, três pares, dois conciliados, um divergente, dois unilaterais. Ponte +0,10 +35,00 −50,00 = −14,90. *Aceite do Fiscal em 2026-12-28, pela tabela do `smoke_conciliacao.py --aceite`, com dados sintéticos; a regra N:1 é injetada na entrada e não fica aprovada para produção. Evidência: `test_motor_debitos.py` e `test_conciliacao_rotas.py`.*
- [x] Duplicar o mesmo item de A impede soma automática. Retirar prova de cobertura de C/D muda suas classes para pendência. *Aceite do Fiscal em 2026-12-28, pela tabela do `smoke_conciliacao.py --aceite`, com dados sintéticos; a duplicação é reconhecida pelo `itemId`. Evidência: `test_ae_item_repetido_em_a_nao_e_somado` e `test_ae_sem_prova_de_cobertura_c_e_d_ficam_pendentes`.*
- [x] Documento oficial com chave que não tem 44 dígitos aparece como não comparável, sem sumir dos totais. *Aceite do Fiscal em 2026-12-28, com o valor fora dos totais comparados e mostrado à parte (ADR 012, seção da 04A-2b.5, D1). Evidência: `test_conciliacao_gravada.py`, `reconciliation.db.test.mjs` e o smoke `--dados-gravados`.*

## Passagem para a próxima etapa

API de resumo/detalhe com runId e ponte de valores. Libera a primeira tela e as trilhas de crédito e financeiro.

**Próximas entregas que usam este resultado.** [05A · Demonstrar o percurso do analista no navegador](SPEC-05A-tela-piloto.md) · [04B · Separar créditos por estágio](SPEC-04B-creditos.md) · [04C · Conciliar pagamentos e recolhimentos por composição](SPEC-04C-financeiro.md) · [04D · Tratar divergências e revisar o período](SPEC-04D-fechamento.md).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
