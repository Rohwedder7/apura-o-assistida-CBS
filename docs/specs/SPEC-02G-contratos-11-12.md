# SPEC 02G · Alinhar a integração aos contratos oficiais de 11/12/2026

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Alinhar o cliente, o worker, a persistência, o simulador e a documentação às páginas oficiais publicadas em 11/12/2026: recursos 1.5, situação 1.4, guia comum 1.2, download 1.1, DARF 1.2 e a URL da Produção Restrita (`/prr-apuracao-cbs/v2`). A situação passa a enviar `codigoErro` também em `EXPIRADA`.

**Entrada.** [02F · Eleger a versão vigente dos fatos da Receita pela data de atualização](SPEC-02F-vigencia.md), [02D · Adotar o formato oficial](SPEC-02D-contrato-oficial.md) e [06F · Ambiente da Receita e endereços](SPEC-06F-ambiente-e-endpoints.md).

**Rastreabilidade.** ADR 006 (máquina de estados), ADR 013 (D6: saneamento do `codigoErro`; divergência 5: tabela de domínio 1.5) e ADR 018 (caminhos por ambiente). Nenhum cenário AT novo. Uma migration aditiva (`202612190001_rfb_dominio_15`), sem UI, sem webhook e sem código de DARF.

**Pontos de partida no repositório.** apps/api/cbs/rfb.py (`RfbClient.status`), apps/api/cbs/worker.py (`_poll`), apps/persistence/src/syncs.ts (`OUTCOME_FIELDS`), apps/api/cbs/rfb_simulator.py, apps/api/cbs/rfb_oficial.py (`SCHEMA_SHA256`), apps/api/cbs/batches.py e apps/persistence/src/coverage.ts (`ORIGENS`/`DOCUMENTOS`), contracts/schemas/rfb/oficial, contracts/rfb-endpoints.json, docs/specs/referencias/api-rfb/.

## O que mudou na fonte oficial

Consulta de 17/12/2026 às páginas públicas (sem credencial):

| Página | Versão | Mudança relevante |
| --- | --- | --- |
| Débitos, créditos | 1.4 (09/12) e 1.5 (11/12) | `urlRetorno` só com HTTPS; URL da Produção Restrita; tabela de domínio de origem e tipo de documento atualizada (seção 5.1) |
| Pagamentos, recolhimentos | 1.4 e 1.5 | `urlRetorno` só com HTTPS; URL da Produção Restrita |
| Situação | 1.3 (27/11) e 1.4 (11/12) | `codigoErro` e `mensagemErro` em `ERRO` **e** `EXPIRADA` (exemplo: `"codigoErro": "EXPIRADA"`); códigos de erro das APIs de DARF; URL da Produção Restrita |
| Guia comum | 1.2 (11/12) | Tabela de limites: 4 requisições por dia, por credencial e por API, reinício à meia-noite (00:00), cota fora dos endpoints de DARF; 240 min = situação de erro; download por 48 h após a conclusão (404 depois) |
| Download | 1.1 (11/12) | URL da Produção Restrita; 404 = `ARQUIVO_INDISPONIVEL` |
| DARF RAD/PCONT | 1.1 (07/12) e 1.2 (11/12) | Agora **assíncronas**: `urlRetorno` no corpo, 201 com `tiqueteSolicitacao`/`tEASegundos`, resultado por download; CNPJ de 8 dígitos no caminho; RAD com `chaveDFE` em lista (1 a 99) |

## Implementação

- **Cliente (`rfb.py`).** `status` lê o `codigoErro` em `ERRO` e `EXPIRADA`, com o mesmo saneamento de D6 (`^([A-Z][A-Z0-9_]{0,63}|[0-9]{1,6})$`; fora do padrão vira nulo). Em `PENDENTE`, `EM_PROCESSAMENTO` e `CONCLUIDA` o campo é ignorado. `mensagemErro` continua descartada. Comentário de cabeçalho atualizado (os nomes de campo deixam de ser suposição).
- **Worker (`worker.py`).** `SITUACAO_EXPIRADA` repassa `remoteErrorCode` (o código já saneado ou nulo).
- **Persistência (`syncs.ts`).** `SITUACAO_EXPIRADA` aceita `remoteErrorCode` opcional, validado pelo mesmo padrão; sem ele o comportamento é o anterior. Formato inválido = 400 sem transição. Nenhum outro outcome ganhou campo.
- **Simulador (`rfb_simulator.py`).** O 201 traz só `tiqueteSolicitacao` e `tEASegundos`. A situação devolve `codigoErro` `ERRO_INTERNO` em `ERRO` e `EXPIRADA` em `EXPIRADA`. O 404 do link traz `codigoErro` `ARQUIVO_INDISPONIVEL`.
- **Schemas de débito e crédito (decisão do usuário, opção A).** `debito-retorno` e `credito-retorno` publicados copiados byte a byte (sha256 `29bcfeed8a68…` e `1cf0d4578584…`, conferidos de novo no download antes da cópia); `MANIFEST.json` com os hashes, `consultadoEm` 2026-12-17 e bloco `pagina` 1.5 dos quatro feeds; `SCHEMA_SHA256` e `CONSULTED_AT` em `rfb_oficial.py`. `revisao` continua "1.0.0"; o `schemaVersion` passa a `rfb-1.0.0.29bcfeed8a68` (débito) e `rfb-1.0.0.1cf0d4578584` (crédito) e distingue os lotes antigos. Arquivo novo valida só pelo schema vigente.
- **União no histórico.** `ORIGENS`/`DOCUMENTOS` em `cbs/batches.py` e `src/coverage.ts` e os CHECKs de `RfbFactVersion` (migration `202612190001_rfb_dominio_15`, só `DROP`/`ADD CONSTRAINT`, nenhuma linha tocada) aceitam a união das tabelas antiga e 1.5. Readiness da persistência exige os CHECKs novos (`…_dominio15_…`). Rollback em `test/fixtures/rollback-0018.sql` (antes do 0017), que aborta se houver fato com código novo.
- **Outros pontos conferidos.** Simulador e fixtures sintéticas só usam origem 0/20 e documento 55 (válidos nas duas tabelas); relatórios e web tratam origem e modelo como inteiros sem enum (`relatorios_api` aceita 0..99). Nada a mudar.
- **Mantido.** Cinco estados, `tEASegundos` −1, `urlRetorno` `""`, `urlAssinadaExpiraEm` opcional, 404 do link seguido de reconsulta da situação, 48 h e 240 min, rotas `/prr-apuracao-cbs/v2`, cota local 2 (demo) e 4 (real).
- **Documentação.** Pacote [api-rfb](referencias/api-rfb/00-indice.md) 00–10, 16 e 17, [contrato de endpoints](../../contracts/rfb-endpoints.json), [conformidade](referencias/conformidade-api-rfb.md), [ADR 006](../decisions/006-cota-abertura-rfb.md), [SPEC 07](SPEC-07-darf-opcional.md) (adiada) e [conexão real](../CONEXAO-RFB.md).

## Critérios de aceite

- [x] Situação `EXPIRADA` com `codigoErro` no padrão guarda o código; número curto vira texto; fora do padrão, longo ou ausente vira nulo; `mensagemErro` não aparece no objeto. *Evidência: `test_rfb_client.py::test_status_expirada_keeps_sanitized_remote_code` (vermelho antes em 2 casos).*
- [x] `PENDENTE`, `EM_PROCESSAMENTO` e `CONCLUIDA` nunca trazem código remoto, mesmo se a Receita enviar. *Evidência: `test_rfb_client.py::test_status_non_error_situations_never_carry_remote_code`.*
- [x] O worker grava `EXPIRADA`/`RFB_SITUACAO_EXPIRADA` com o código saneado (ou nulo) e sem mensagem na transição. *Evidência: `test_sync_worker.py::test_situacao_expirada_persists_sanitized_remote_code` (vermelho antes no caso com código).*
- [x] A persistência aceita `SITUACAO_EXPIRADA` com e sem `remoteErrorCode` e recusa formato inválido sem alterar solicitação nem job. *Evidência: `syncs.db.test.mjs` "SPEC 02G: SITUACAO_EXPIRADA grava o remoteErrorCode saneado…" (vermelho antes); `syncs.validation.test.mjs` "valores fora da faixa ou do formato".*
- [x] O simulador segue os exemplos oficiais: 201 sem `situacao`; `ERRO_INTERNO` e `EXPIRADA` na situação; `ARQUIVO_INDISPONIVEL` no 404 do link. *Evidência: `test_rfb_simulator.py::test_open_201_has_only_ticket_and_eta`, `::test_terminal_status_carries_official_error_code`, `::test_download_unknown_ticket_is_404_with_official_code` (vermelhos antes).*
- [x] Arquivo com origem/documento novos (débito 23/83, 56/98, 34/55; crédito 23/83, 52/98) é aceito pelo schema vigente e gera fatos com a identidade `of1:{origem}:{documento}:…`; `schemaVersion` distingue o schema novo. *Evidência: `test_rfb_oficial.py::test_02g_new_domain_values_are_accepted_by_current_schema`, `::test_02g_schema_version_distinguishes_the_new_debit_and_credit_schemas` (vermelhos antes).*
- [x] Código retirado na entrada é recusado: débito documento 64/94, crédito documento 64 e origem 21/30/55 = `ARQUIVO_SCHEMA_INCOMPATIVEL` em quarentena com o caminho do campo. *Evidência: `test_rfb_oficial.py::test_02g_retired_domain_values_are_rejected_on_entry` (vermelho antes).*
- [x] Fronteira e banco aceitam a união: fato novo (56/98, 23/83, 34/55) promovido e gravado; crédito antigo (21/64, 55/94) continua aceito; fora da união (57, 35, 99, 84) recusado sem gravar nada. *Evidência: `test_batches_contract.py::test_02g_*` e `oficial.db.test.mjs` "02G · origem e documento novos…" (vermelhos antes: 400).*
- [x] Migration aditiva: base na 0017 com fato antigo (21/64) mantém fatos e evidência byte a byte, readiness 503→200, sem drift; código novo passa e fora da união continua recusado; rollback aborta com fato novo e, sem ele, volta aos CHECKs antigos e reaplica. *Evidência: `migration.db.test.mjs` "migration 202612190001…" (2 testes) e o rollback-0018 em todas as cadeias de rollback.*
- [ ] Confirmação em ambiente autorizado (QAS) do `codigoErro` em `EXPIRADA` e do 404 do link.

## Lacunas registradas (sem mudança de comportamento)

1. **240 min: erro ou expirada.** O guia comum (1.2) diz que o limite leva à "situação de erro"; a página de situação (1.4) exemplifica `EXPIRADA` com a mensagem "Tempo limite de processamento excedido (240 minutos)". O worker continua encerrando por `DEADLINE_EXCEEDED` (`RFB_PROCESSAMENTO_EXCEDIDO`) sem um GET final da situação.
2. **Fuso da cota.** A fonte diz "meia-noite (00:00)" sem fuso. `America/Sao_Paulo` continua suposição (ADR 006 D2).
3. **Sem ETA na situação.** A página 1.4 não lista `tEASegundos` entre os campos retornados; o cliente continua aceitando o campo quando vier e tratando ausência como estimativa desconhecida.
4. **DARF pronto.** As páginas dizem que o resultado vem por download via `urlAssinada`, mas a forma de entrega (mesmo `/download/{tiquete}`, natureza do `linkDarfPDF`) não foi confirmada. A SPEC 07 está adiada.

## Pendências

- **Lotes já em quarentena por código novo (parecer, sem implementação).** Quando o schema antigo recusou o arquivo, o worker já tinha gravado o bruto no armazenamento privado (content-addressed, ref derivável de ambiente, raiz, feed e `rejectedSha256`) e marcou a solicitação `CONCLUIDA` com `ARQUIVO_SCHEMA_INCOMPATIVEL`, `rejectionPath` (por exemplo `/apuracao/0/debitos/3/origem` ou `…/documento`) e o job `FAILED` não retentável. Não existe caminho de reprocessamento: o job não volta à fila e nenhuma rota reprocessa um bruto guardado. Tecnicamente é viável sem nova chamada à Receita (reler o bruto pelo hash, conferir o sha256, reaplicar `OfficialCatalog.parse` com o tíquete e a raiz da solicitação e promover), mas exige uma fatia própria com regra de identidade/idempotência, evento de auditoria e decisão de cobertura. Nova consulta à Receita não é substituto seguro: a API devolve só o que mudou desde a última consulta concluída sem erro (recorte de até 8 dias), então os fatos daquele arquivo podem não voltar. Para identificar candidatos: solicitações com `errorCode = 'ARQUIVO_SCHEMA_INCOMPATIVEL'` e `rejectionPath` terminando em `/origem` ou `/documento`, nos feeds de débito e crédito.
- **Origem 55 mudou de descrição** entre as tabelas (débito). Os fatos guardam só o código; qualquer rótulo futuro precisa usar o `schemaVersion` do lote.
- O código de `EXPIRADA` e o 404 do link ainda não foram observados em QAS.
- Os schemas DARF publicados (sha256 `b91cfccb3121…` RAD, `07fe51f05546…` PCONT) exigem `tiqueteSolicitacao`; não estão vendorizados (SPEC 07 adiada).

## Passagem para a próxima etapa

Commit da 02G e atualização do `cbs-local` (migration 0018; worker, API e persistência juntos). Decidir se os lotes em quarentena por código novo serão reprocessados (fatia própria). Confirmar em QAS o `codigoErro` de `EXPIRADA`. Depois, 02H (histórico tipado).
