# ADR 007 · Download isolado, bruto privado e promoção com lease

Status: proposta da SPEC 02B, aguardando revisão do solicitante. Nenhuma aprovação fiscal decorre desta decisão.

## Decisão

- O link autenticado é obtido por `RfbClient` com Bearer. O objeto usa outro transporte, sem `Authorization`, cookies ou identidade da rede da Receita. O destino precisa ser HTTPS, exato na allowlist, em porta 443, sem usuário/senha e resolvido somente para IP público. Redirects são bloqueados e o corpo é limitado antes e durante o stream.
- A URL assinada nunca é persistida ou registrada. O bruto permanece em volume privado, somente no worker, no caminho `rfb/{environment}/{baseCnpj}/{feed}/{sha256}.json`, com diretórios `0700`, arquivo `0600`, gravação atômica e validação de hash na leitura.
- A promoção do lote e a conclusão do `Job` formam a mesma operação no serviço Prisma, sob o lease e a versão. Um `SYNC_FEED` com job não admite promoção sem lease. Repetir o mesmo conteúdo reaproveita o lote; conteúdo diferente não ultrapassa o fence do job.
- A conclusão da consulta grava `concludedAt` e torna o job elegível imediatamente. Um 404 do endpoint autenticado de link causa nova leitura da situação pelo mesmo tíquete, nunca outro POST. Se o estado remoto ainda estiver concluído, o worker reagenda; se estiver expirado, cria uma lacuna explícita.
- O prazo local de recuperação é 48 horas desde `concludedAt`. DOWNLOAD_RETRY fica em 60..900 segundos, acumula `downloadTries` e não consome tentativa de falha planejada. Depois de 48 horas só a transição para `EXPIRADA/RFB_DOWNLOAD_PRAZO_EXCEDIDO` é admitida.
- Os quatro schemas em `contracts/schemas/rfb` são sintéticos (`sint-1`, substituída pela `sint-2` no [ADR 008](008-cobertura-fatos.md)), gerados pelo modelo Pydantic e fixados por SHA-256. O manifesto marca explicitamente que a revisão oficial da Receita está PENDENTE e ainda não tem hash. Campos extras são preservados no bruto; campos obrigatórios ausentes isolam o lote sem promoção.

## Recuperação

- A migration `202612050001_download_rfb` preenche `concludedAt` com `updatedAt` para consultas 02A em `CONCLUIDA` e acorda somente jobs estacionados em `AGUARDA_DOWNLOAD`.
- Falha da migration não altera as versões anteriores; use `prisma migrate resolve --rolled-back 202612050001_download_rfb` antes de reaplicar.
- Rollback manual testado em `apps/persistence/test/fixtures/rollback-0005.sql`: remove o CHECK e a coluna, mantendo os lotes já promovidos e as migrations anteriores.

## Pendências

- Confirmar os quatro schemas oficiais e seus hashes na documentação vigente autorizada.
- Confirmar os campos oficiais `urlAssinada`, `urlAssinadaExpiraEm`, formato do tíquete e allowlist de storage por ambiente.
- Determinar retenção corporativa, criptografia e auditoria do objeto bruto fora do piloto local.

## Nota da SPEC 02D (ADR 013)

O endpoint de link passa a enviar `Accept: application/json` e a distinguir 401 `RFB_NAO_AUTORIZADO`, 403 `RFB_ACESSO_NEGADO`, 404 `RFB_ARQUIVO_INDISPONIVEL`, 429 `RFB_LIMITE_REQUISICOES` e 5xx `RFB_LINK_INDISPONIVEL`, todos retentáveis na janela de 48 h. O arquivo é validado contra os schemas oficiais 1.0.0 (`contracts/schemas/rfb/oficial`); a recusa grava `rejectionPath` (JSON Pointer seguro) e `rejectedSha256` do bruto guardado. O limite de 5 MiB continua local e configurável.
