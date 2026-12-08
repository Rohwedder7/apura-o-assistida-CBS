# SPEC 03A · Ler, mapear e pré-validar CSV e Excel

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Envio de arquivo com prévia e diagnóstico por aba, linha e coluna.

**Entrada.** [01B · Executar jobs recuperáveis](SPEC-01B-jobs.md).

**Rastreabilidade.** RF-02, RF-03, RF-04. Cenários associados: AT-02, AT-03, AT-21. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/api/cbs, fixtures/sap-saidas.demo.csv, apps/web/src.

## Implementação

1. Selecionar CSV ou XLSX, aba, cabeçalho, separador e localidade; aplicar limites do PRD durante leitura.
2. Mapear campos do layout canônico e mostrar valores originais e normalizados. Chaves longas devem entrar como texto.
3. Exibir linhas ignoradas, rejeitadas e aptas, totais separados por métrica e controles do extrato SAP.

## Contrato desta entrega

POST /api/v1/importacoes recebe multipart e retorna 202 + importId. GET /api/v1/importacoes/{id}/previa deve paginar erros. Limites propostos do piloto: 25 MiB recebidos, 150 MiB descompactados e 100 mil linhas. Definir como o operador envia o mapeamento selecionado antes de confirmar.

Decisão desta fatia ([ADR 009](../decisions/009-leitura-sap-rascunho.md)): o mapeamento vai na parte `contexto` do mesmo multipart, antes da leitura. Outro mapeamento sobre o mesmo bruto gera outro rascunho, e o replay devolve o mesmo `importId`. `GET /api/v1/importacoes/{id}/erros?apos&limite` pagina além da primeira página da prévia. O layout implementado é o sintético `sap-sint-1`; o layout real e a aprovação fiscal continuam PENDENTES. Nenhuma UI foi implementada nesta fatia.

## Contrato da Receita (api-rfb)

O layout SAP é nosso, mas precisa comportar a identidade do arquivo oficial ([schema de débito](referencias/api-rfb/12-schema-debito.md)): `chave` de **1 a 100 caracteres** e 13 modelos de documento. O layout `sap-sint-1` aceita só chave de 44 dígitos, suficiente para NF-e no piloto. Documentos com outro formato de chave ainda não podem ser importados.

## Critérios de aceite

- [x] Em CSV e XLSX, a chave de 44 dígitos permanece integral e 1.234,56 gera 1234.56. *Evidência de software (AT-02, layout sintético): `test_sap_import.py`, `test_importacoes_api.py` e `test_sap_worker.py`; não é aceite fiscal.*
- [x] Fórmula em coluna mapeada ou chave danificada gera motivo com posição e impede confirmação. *Evidência de software (AT-03): `test_sap_import.py`, `test_importacoes_api.py`, `test_sap_worker.py` e `sap.db.test.mjs` (PostgreSQL real; o banco recusa `VALIDADO` com inconsistência). A confirmação em si é da 03B (AT-04).*
- [ ] Um layout aprovado aceita a chave de documentos que não são NF-e, até 100 caracteres, sem truncar.

## Passagem para a próxima etapa

Prévia endereçável por importId, versão de layout e relatório de inconsistências.

**Próximas entregas que usam este resultado.** [03B · Confirmar, corrigir e substituir lote SAP](SPEC-03B-promocao-sap.md).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
