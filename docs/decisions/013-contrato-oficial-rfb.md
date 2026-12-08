# ADR 013 · Contrato oficial dos arquivos da Receita e token real desligado por padrão (SPEC 02D)

Status: proposta da fatia 02D, aguarda revisão. Nenhuma aprovação fiscal decorre desta decisão e o sistema **não está conectado à Receita real**: o modo real continua desligado por padrão e nada foi homologado (SPEC 06B). Complementa o [ADR 006](006-cota-abertura-rfb.md) (cota e abertura), o [ADR 007](007-download-rfb.md) (download) e o [ADR 008](008-cobertura-fatos.md) (fatos e cobertura).

## Fontes

- Pacote [api-rfb](../specs/referencias/api-rfb/00-indice.md) (consulta de 06/12/2026), fonte governante.
- Schemas oficiais baixados em 07/12/2026 de `docs.receitafederal.gov.br/apuracao-cbs/schemas/{debito,credito,pagamento,recolhimento}-retorno.schema.json` (documento público, sem credencial), copiados byte a byte em `contracts/schemas/rfb/oficial/`. Revisão 1.0.0 informada pelas páginas; SHA-256 no `MANIFEST.json` e fixados em `apps/api/cbs/rfb_oficial.py`.
- Páginas `{debito,credito,pagamentos,recolhimentos}.html` (versão do documento 1.3) baixadas no mesmo dia para ler a seção 5 (regras de omissão) e a seção 7 (exemplos). Elas não foram copiadas para o repositório porque os exemplos trazem identificadores de terceiros; o hash de cada página está no manifesto.

## Decisões

- **D1 · Ambiente do worker.** O modo real só reclama jobs de `CBS_RFB_ENVIRONMENT` (`homologacao` ou `producao`) pelo filtro `environment` de `claim_job`. O modo simulado só reclama `demo`. Jobs `demo` nunca vão à Receita.
- **D2 · Credencial.** As chaves cadastradas na tela de Configurações (`CompanyApiKey`) **não** são consumidas pelo worker. A credencial vem de arquivos montados apenas no worker (`CBS_RFB_CLIENT_ID_FILE`, `CBS_RFB_CLIENT_SECRET_FILE`), lidos a cada emissão de token.
- **D3 · Partida fechada.** Com `CBS_RFB_MODE=real`, o worker exige `CBS_RFB_REAL_ENABLED=true` e falha na partida, citando só o nome da variável (`RfbConfigError`), se faltar ou for inválida qualquer uma de: `CBS_RFB_ENVIRONMENT`, `CBS_RFB_BASE_URL` (sem default), `CBS_RFB_TOKEN_URL`, `CBS_RFB_API_HOSTS`, `CBS_RFB_DOWNLOAD_HOSTS`, `CBS_RFB_CLIENT_ID_FILE`, `CBS_RFB_CLIENT_SECRET_FILE`, `CBS_RFB_CREDENTIAL_REF`, `CBS_RFB_TOKEN_AUTH` (`basic`, sem default). URLs da API e do token: HTTPS, porta 443, sem credencial embutida, query ou fragmento, e host em `CBS_RFB_API_HOSTS`.
- **D4 · Requisição de token.** `POST` form `grant_type=client_credentials`, `Authorization: Basic` com `client_id:client_secret` codificados como form (RFC 6749 §2.3.1), `Accept: application/json`, sem `scope`. Validade `min(expires_in, 3600)` ou 3600 sem `expires_in` inteiro positivo; margem de 60 s. 400/401/403 = `RFB_TOKEN_RECUSADO` (terminal); 429/5xx/transporte/resposta malformada = `RFB_TOKEN_INDISPONIVEL` (retentável). **Formato pendente de homologação.**
- **D5 · Orçamento.** Token só em memória do processo, nunca em banco, log ou navegador. Orçamento de 2 tokens por hora deslizante por ambiente e credencial lógica, persistido em `RfbTokenReservation` (falha conta). Dentro do processo, `asyncio.Lock`; entre processos, uma renovação em voo (`RESERVED` com menos de 60 s) sob `pg_advisory_xact_lock(727008, hashtext(env|credentialRef))`. Rotas internas: `POST /internal/v1/rfb-token/reservations` → `201 {reservationId}` | `409 TOKEN_BUDGET_EXHAUSTED {nextEligibleAt}` | `409 TOKEN_RENEWAL_IN_PROGRESS`; `POST .../:id/outcome {outcome: ISSUED|FAILED, holder}`. 401/403 da API não renovam antes do vencimento (não há invalidação). O token é obtido antes do `open-intent`.
- **D6 · Erro remoto.** `codigoErro` é persistido em `SyncRequest.remoteErrorCode` só se casar `^([A-Z][A-Z0-9_]{0,63}|[0-9]{1,6})$` (inteiro curto vira texto); `mensagemErro` é descartada sempre. Zerado no `open-intent`.
- **D7 · Abertura incerta.** Abertura com 500, 404 ou outro status inesperado continua `ABERTURA_INCERTA`, sem repetição (o `codigoErro` saneado vai junto). 400 = `RFB_REQUISICAO_INVALIDA`, 401 = `RFB_NAO_AUTORIZADO`, 403 = `RFB_ACESSO_NEGADO`, 429 = limitação (ADR 006).
- **Mapa HTTP da situação e do link.** Situação: 400 `RFB_REQUISICAO_INVALIDA`, 401 `RFB_NAO_AUTORIZADO`, 403 `RFB_ACESSO_NEGADO`, 404 `RFB_TIQUETE_DESCONHECIDO`, 429 `RFB_LIMITE_REQUISICOES` (nova consulta em `min(Retry-After, 300)` s, mesma solicitação), 5xx `RFB_INDISPONIVEL`; desconhecida = `RFB_RESPOSTA_INVALIDA`, nada promovido; os demais erros fazem `fail_job` retentável. Link (`Accept: application/json`): 401 `RFB_NAO_AUTORIZADO`, 403 `RFB_ACESSO_NEGADO`, 404 `RFB_ARQUIVO_INDISPONIVEL` (reconsulta a situação), 429 `RFB_LIMITE_REQUISICOES`, 5xx `RFB_LINK_INDISPONIVEL`, todos `DOWNLOAD_RETRY` dentro da janela de 48 h.
- **D8 · Identidade.** `itemKey` de documento = `of1:{origem}:{documento}:{chave}`; financeiro = `of1:{tipo}:{numeroDARF}:{sequencial}`. O fato é `(ambiente, raiz, feed, itemKey, PA, métrica)`. Identidade repetida no mesmo arquivo = quarentena (`ARQUIVO_FATO_DUPLICADO`).
- **D9 · Omissão de zeros.** Confirmada nos bytes das páginas: débitos ("com exceção dos campos apurado e saldoDevedor, os demais campos de valor não serão exibidos se o resultado for igual a zero") e créditos ("... apurado e saldoCredor ...; os objetos apropriacao, utilizacao e naoUtilizado são incluídos mesmo quando seus valores são zero"). Só nesses dois feeds o opcional omitido grava `0.00` com `valueSource = OMITIDO_ZERO`; valor presente = `INFORMADO`. Pagamentos e recolhimentos têm todos os valores obrigatórios.
- **D10 · Origem.** `originAt` = `atualizacao` em débitos/créditos (`originSource = ATUALIZADO_EM`) e `geradoEm` no financeiro (`GERADO_EM`). `atualizacao > geradoEm` continua quarentena.
- **D11 · Raiz numérica.** `POST /api/v1/sincronizacoes` com raiz não numérica = `422 RAIZ_NAO_SUPORTADA_RFB`; job já enfileirado com raiz alfanumérica é rejeitado pelo worker sem HTTP. Leitura, cobertura e camada SAP continuam alfanuméricas.
- **D12 · Versões.** `versoes[].chave` da cobertura carrega a identidade `of1` nos fatos oficiais. Formato e hash dos lotes `sint-2` já promovidos não mudam.
- **D13 · Limites locais.** Até 20.000 fatos por lote numa transação (`ARQUIVO_LOTE_ACIMA_DO_LIMITE`); download de 5 MiB configurável (`CBS_RFB_DOWNLOAD_MAX_BYTES`). Ambos são limites locais, não publicados pela Receita.

## Parser oficial (`apps/api/cbs/rfb_oficial.py`)

- Draft 2020-12 com `FormatChecker` (`date-time` só é verificado com `rfc3339-validator`; teste dedicado) e `parse_float=Decimal` no documento e no schema (`multipleOf: 0.01` exato). Nenhuma `$ref` remota: o catálogo recusa `$ref` que não comece com `#` e o registro não busca recursos.
- `\d` do `pattern` aceita dígitos Unicode e `re.search` aceita `\n` final: `ni`, `niConsumidor`, `numeroDARF`, PA e NIs de 14 posições são revalidados com `[0-9]` e `fullmatch`.
- Quarentena também para texto com NUL, valor fora de `NUMERIC(18,2)` e PA fora de 2020..2099 (restrição local do banco). Erro devolve um JSON Pointer seguro (só índices e nomes `[A-Za-z0-9_]`, até 256 caracteres).
- `schemaVersion = rfb-1.0.0.<sha256[:12]>`. `niConsumidor` é validado e nunca define escopo; o escopo é `ni` igual à raiz do tíquete.
- `attributes` é fechado: `emissao`, `registro`, `dataArrecadacao`, `vencimento`, `chaveDFE`, `niAdquirente`, `niContribuinte`, `niFornecedor` (texto como veio no arquivo).
- Métricas novas: `DEBITO_{EXCEDENTE,INEXIGIVEL,SUSPENSO,PGTO_ANTECIPADO}`, `CREDITO_{EXCEDENTE,INAPROPRIAVEL,SUSPENSO,PRESCRITO,INUTILIZAVEL,RESTABELECIDO,PEDIDO_RESSARCIMENTO}`. As antigas permanecem. Perspectiva: `CONTRIBUINTE` em pagamentos, `ADQUIRENTE` em recolhimentos.

## Divergências encontradas

1. **Vencimento RAD em pagamentos.** O schema baixado (e a página 14 do pacote) exige `date-time` no ramo RAD. O exemplo publicado na seção 7 de `pagamentos.html` e a tabela da seção 5 trazem `vencimento` como `date` (`2026-09-20`). Com `FormatChecker` ativo o exemplo **falha** no próprio schema; sem verificação de formato ele passa, o que explica a afirmação do índice (00) de que os quatro exemplos passaram. Os outros três exemplos passam com formato ligado. Decisão: o schema fixado por hash prevalece e o RAD com `date` é recusado (critério 2 da SPEC). A fixture sintética de pagamentos foi derivada do exemplo com `vencimento` RAD convertido para `date-time` (`T00:00:00Z`), por isso o critério 1 da SPEC não é marcado. Confirmar com a Receita na homologação (06B); se o arquivo real vier com `date`, todo lote de pagamentos com RAD ficará em quarentena.
2. **`$id` só no schema de crédito** (`https://api.receitafederal.gov.br/schemas/credito-retorno.schema.json`). Sem efeito: as `$ref` são locais e nada é buscado.
3. **Sem divergência com as páginas 12 a 15** nos campos, obrigatoriedades, enumerações e padrões. Nada afeta a identidade D8.

## Virada (02D-4)

- `rfb_feeds.py` mantém `FEEDS`, `METRICS` (superconjunto), `PA_PATTERN`, `ALL_METRICS` e `FEED_OF_METRIC` e expõe o catálogo oficial; o gerador e os schemas `sint-2` saíram. Fixtures antigas ficam em `fixtures/rfb-objetos/legado-sint1` e `legado-sint2` só como casos de recusa.
- O worker usa o parser oficial, envia a forma oficial do fato, chama `heartbeat_job(lease, 120)` antes de registrar o lote e, na recusa, grava `rejectionPath` e `rejectedSha256`.
- D11 no worker: job `SOLICITADA`/`COTA_ESGOTADA` com raiz alfanumérica recebe a transição nova `LOCAL_REJECTED` (→ `ERRO`, `RAIZ_NAO_SUPORTADA_RFB`), sem HTTP e sem reserva de cota. A transição existe para que a solicitação não fique `SOLICITADA` ocupando a cota pendente do bucket.
- AT-19 no contrato oficial: o schema publicado é fechado (`additionalProperties: false`). Campo extra passa a isolar o lote em quarentena (o bruto continua guardado) em vez da política RETER_BRUTO da `sint-2`.
- Simulador: quatro formatos oficiais, PA 11/2026, corpos `codigoErro`/`mensagemErro` sintéticos e raízes `99900001..99900012` na ordem dos cenários (`99900001` conclui o ciclo; `99900008` termina em ERRO).
- UI (U0): raiz com 8 dígitos (`inputMode="numeric"`, sem maiúsculas), padrão `00123456`.
- `harness/smoke_rfb.py` entra no job de smoke do CI.

## Pendências (SPEC 06B)

Formato exato da requisição de token e escopos; hosts reais da API, do token e do objeto; egress do worker (a rede `interno` do compose não tem saída); fuso e horário do reinício da cota diária; limites de tamanho e de fatos; vencimento RAD (divergência 1). Rollback das migrations: `rollback-0010.sql` e `rollback-0011.sql`.
