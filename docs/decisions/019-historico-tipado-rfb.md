# ADR 019 · Histórico tipado dos arquivos da Receita, backfill e reprocessamento (SPEC 02H)

Status: proposta, implementada por software (S0–S5, 2026-12-17); aguarda revisão do usuário. Complementa o [ADR 008](008-cobertura-fatos.md) (vigência), o [ADR 013](013-contrato-oficial-rfb.md) (contrato oficial, divergência 5) e o [ADR 015](015-relatorios-receita-do-banco.md) (Receita lida do banco). Detalhes e evidências na [SPEC 02H](../specs/SPEC-02H-historico-tipado.md).

## Contexto

O arquivo oficial era guardado só como fatos EAV (`SourceBatchItem` + `RfbFactVersion`) e como bruto no volume privado. Campos do arquivo sem métrica (tíquete, NIs, emissão, DARF, composição) não eram consultáveis em SQL, lotes antigos não tinham forma tipada e os arquivos recusados pela troca da tabela 5.1 (02G) ficavam em quarentena sem caminho de volta.

## Decisões

- **D1 · Tabelas tipadas paralelas ao EAV, append-only.** Seis tabelas (`RfbArquivo`, débito, crédito, DARF, composição e `RfbSchemaDrift`), gravadas na mesma transação da promoção com paridade conferida contra os itens (400 `HISTORICO_DIVERGENTE` sem resíduo). O EAV continua sendo a fonte de leitura; a troca fica na 04E.
- **D2 · Backfill pelo bruto e pelo schema do próprio lote.** Job `RFB_BACKFILL` por lote oficial (`schemaVersion` rfb-*) sem `RfbArquivo`, chave `backfill:{lote}:{falhas anteriores + 1}`. O worker relê o bruto pelo `rawRef`, confere o hash do nome e o sha256 do lote e valida pelo schema da versão do lote (os anteriores de débito e crédito vendorizados em `contracts/schemas/rfb/oficial/historico`, fixados por sha256). A persistência confere a paridade contra os `RfbFactVersion` daquele lote e grava com `knownAt = SourceBatch.capturedAt` e `escritaPor = BACKFILL`. Falha terminal (bruto ausente, hash, schema desconhecido, paridade) = drift `BACKFILL` e job FAILED; uma nova rodada cria outro job.
- **D3 · Reprocessamento da quarentena sem nova consulta.** Job `RFB_REPROCESS` por (solicitação, schema vigente), chave `reproc:{solicitação}:{schema}`, elegível só para `ARQUIVO_SCHEMA_INCOMPATIVEL` com `rejectedSha256`, job FAILED e sem lote. O worker relê o bruto pelo hash, valida pelo schema vigente e promove pela rota do lote com o lease do job (`escritaPor = REPROCESSAMENTO`, `knownAt` = promoção, `originAt` do arquivo, declaração sempre INDETERMINADA). A solicitação recusada e o job original não mudam. Ainda incompatível = drift `REPROCESSAMENTO` e job SUCCEEDED com `{codigo, rejectionPath, schemaVersion}`.
- **D4 · Sem Receita e sem configuração.** Os dois kinds são tratados antes da resolução do cliente: zero configuração, token ou HTTP. Cada worker reclama só o seu ambiente (`worker` em demo; `rfb-worker` em homologacao/producao). Só as rotas `/internal/v1/rfb-history` os criam; `POST /internal/v1/jobs` recusa.
- **D5 · Lacuna por corte.** A evidência de cobertura mantém a lacuna da solicitação reprocessada em cortes anteriores à captura do lote reprocessado (`batch IS NULL OR batch.capturedAt > corte`).
- **D6 · Auditoria sem contar consulta.** Reprocessamento reusa `CONSULTA_INGERIDA` (código `REPROCESSADA`) e `CONSULTA_ESTADO` (`REPROCESSAMENTO_INCOMPATIVEL`), do job de reprocessamento. O monitoramento só considera eventos de `SYNC_FEED`/`RFB_TOKEN_TEST` (ou sem job), e a trilha da 06G só lê jobs `SYNC_FEED`.
- **D7 · Regra de vigência tipada (para a 04E).** Vence a maior `atualizacao` com `knownAt <= corte`; empate = menor `knownAt`, depois menor versão do lote; `valorHash` divergente no empate = conflito. `GET /internal/v1/rfb-history/current` aplica a regra e é equivalente ao `rfb-snapshot` (mesma seleção); nenhum relatório a usa ainda.

## Riscos aceitos

- Bruto apagado ou adulterado deixa o lote sem histórico (drift `BRUTO_AUSENTE`/`HASH_DIVERGENTE`); o EAV continua válido.
- Schema anterior de pagamentos e recolhimentos não mudou; se a Receita republicar com a mesma revisão, será preciso vendorizar a versão anterior antes do backfill desses feeds.
- O reprocessamento promove um arquivo antigo com `knownAt` atual: a vigência por `originAt` impede que ele vença versões mais novas, mas o lote aparece como capturado na data do reprocessamento.
