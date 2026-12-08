# SPEC 02E · Ler sincronizações, lotes e fatos da Receita já gravados

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Quatro leituras públicas sobre dados locais: lista de sincronizações com consulta e ingestão separadas, lotes RFB promovidos, fatos de um lote e a última versão conhecida dos fatos por feed e PA.

**Entrada.** [02D · Adotar o formato oficial dos arquivos e a autenticação real](SPEC-02D-contrato-oficial.md).

**Rastreabilidade.** RF-05, RF-06, RF-12. Nenhum cenário AT novo; os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/api/cbs/sincronizacoes.py, apps/api/cbs/lotes_rfb.py, apps/api/cbs/syncs.py, apps/api/cbs/persistence.py, apps/persistence/src/rfbReads.ts, harness/smoke_rfb.py.

## Por que esta entrega existe

A interface e a conciliação precisam ver o que já chegou da Receita sem abrir consulta nem baixar arquivo. Até a 02D só havia o detalhe de uma sincronização por `jobId`; lotes e fatos RFB não tinham leitura pública.

## Implementação

- **Fronteira.** O FastAPI faz contrato, validação, derivação de `ingestao`, mensagens e allowlist (modelos montados campo a campo). O serviço TypeScript (`rfbReads.ts`) aplica `environment` e `baseCnpj` em toda query e no cursor, com `select` explícito. Sem migration, sem índice novo, sem mudança no nginx.
- **Comum.** Sessão obrigatória; `environment` e `baseCnpj` (`^[0-9A-Z]{8}$`) obrigatórios; só `demo` (outro ambiente = 422 `AMBIENTE_NAO_SUPORTADO`); `limite`, `apos`, `proximo`; envelope `{code, message, correlationId, retryable}`. Escopo sem dados = 200 com `itens: []`. Nenhum GET escreve nem chama a Receita.
- **`GET /api/v1/sincronizacoes`** (`feed` opcional, `apos` = `jobId`, `limite` 1..100, padrão 50). Ordem `openedAt DESC, id DESC`. Keyset comparado no SQL contra a linha do cursor relida no mesmo escopo e filtro (o `timestamptz(6)` não passa por JS). Só jobs `SYNC_FEED`, escopo conferido em `Job` e em `SyncRequest`. `consulta.situacao` é a situação **registrada localmente**: inclui estados anteriores à abertura e recusas locais, não é o que a Receita informaria agora. `ingestao.estado`, nesta precedência: job `SUCCEEDED` com `result.batchId` = `PROMOVIDA` (cobre conteúdo repetido que aponta lote anterior); `CONCLUIDA` e job `FAILED` = `REJEITADA`; `CONCLUIDA` e job `QUEUED`/`RUNNING` = `AGUARDANDO_DOWNLOAD`; `ERRO`, `EXPIRADA`, `ABERTURA_INCERTA` = `SEM_ARQUIVO`; `SOLICITADA`, `ABRINDO`, `COTA_ESGOTADA`, `PENDENTE`, `EM_PROCESSAMENTO` = `NAO_INICIADA`; o resto (legado) = `INDETERMINADA`. `proximaTentativaEm` só com job `QUEUED`. `erro` segue a regra do detalhe.
- **`GET /api/v1/lotes-rfb`** (`feed` obrigatório, `apos` = versão, `limite` 1..100). Reusa a rota interna de lotes; `rawRef` e `rawBytes` são omitidos. Ordem `versao ASC`. "Lote promovido" = toda linha de `SourceBatch` da origem `RFB_<feed>`.
- **`GET /api/v1/lotes-rfb/{loteId}/fatos`** (`apos` = ordinal, `limite` 1..500, padrão 100). Lote fora do escopo = 404 `LOTE_RFB_NAO_ENCONTRADO`; lote legado sem fatos = 200 vazio.
- **`GET /api/v1/fatos-rfb`** (`feed` e `pa` obrigatórios, `apos` = id do fato, `limite` 1..500). `semantica: "ULTIMA_VERSAO_CONHECIDA"` por `(itemKey, metrica)`: um fato ausente de um lote mais novo continua listado. Não é saldo nem apuração e não traz totais. Ordem `itemKey, metrica`.
- **Cursor.** `apos` malformado ou inexistente no escopo e filtro = 422 `CURSOR_INVALIDO`.

## Contrato desta entrega

Item de fato: `loteId, ordinal, feed, pa, metrica, valor` (string `^-?\d+\.\d{2}$`, `Decimal` sem float), `valueSource` (`INFORMADO | OMITIDO_ZERO | null`), `identidade {itemKey, origem, documento, chave, tipo, numeroDarf, sequencial}` (nulos conforme a forma; fato `sint-2` só com `itemKey`), `perspectiva, caminhoOrigem, versaoFato, origemEm, origemFonte, conhecidoEm`.

Nunca expostos: `attributes` (inclui `niConsumidor` e NIs de terceiros), `rawRef`, `rawBytes`, URL e bruto, `credentialRef`, `idempotencyKey`, `requestId`, `contentHash`, lease, checkpoint, payload e mensagem remota. O tíquete fica fora da lista (o PRD pede mascaramento por perfil, ainda inexistente); o detalhe por `jobId` não muda. `codigoErroRemoto`, `caminho` e `sha256` da rejeição são expostos só se casarem de novo o padrão na saída; senão viram `null`.

**Residual.** A chave de DF-e embute o CNPJ do emitente e o `itemKey` a repete; ambos são expostos a quem tem sessão no escopo.

## Contrato da Receita (api-rfb)

Estas rotas são da aplicação; a Receita não publica leitura de lotes ou fatos. Os campos oficiais abaixo estão gravados, mas **ainda não são expostos**, e as páginas [02](referencias/api-rfb/02-debitos.md), [04](referencias/api-rfb/04-pagamentos.md) e [05](referencias/api-rfb/05-recolhimentos.md) os pedem para a conferência:

- débito e crédito: `emissao`, `registro` (a `atualizacao` aparece como `origemEm`);
- pagamentos e recolhimentos: `dataArrecadacao`, `vencimento`, `chaveDFE`, `niAdquirente`, `niContribuinte`, `niFornecedor`.

Expor esses campos depende da autorização por empresa da [06A](SPEC-06A-acessos.md).

## Critérios de aceite

- [x] Só itens do escopo e nenhum campo proibido, inclusive com `attributes` semeado com NI sentinela. *Evidência: `rfbReads.db.test.mjs`, `test_leitura_rfb_api.py` (varredura por NI, `rawRef`, tíquete e URL) e o `smoke_rfb.py`.*
- [x] Consulta e ingestão em blocos separados, com a tabela completa de `ingestao.estado`. *Evidência: `test_leitura_rfb_api.py::test_ingestion_state_table`.*
- [x] `valor` em string e `valueSource` preservado, inclusive `OMITIDO_ZERO`; valor numérico vindo do serviço é recusado. *Evidência: `test_leitura_rfb_contract.py` e `rfbReads.db.test.mjs`.*
- [x] Paginar com `limite=1` até `proximo=null` reproduz o conjunto, com `openedAt` idêntico e diferindo só em microssegundos. *Evidência: `rfbReads.db.test.mjs` e o smoke.*
- [x] Nenhuma chamada à Receita e nenhuma linha criada ou alterada pelos GETs. *Evidência: fake que reprova escrita e transporte de rede bloqueado em `test_leitura_rfb_api.py`; smoke compara situação, tentativas e `atualizadaEm` antes e depois.*
- [x] As rotas respondem pelo proxy em 127.0.0.1. *Evidência: smoke em projeto descartável (porta 18085).*
- [ ] Com autorização por empresa, o detalhe do fato expõe as datas, o fornecedor e a chave de DF-e exigidos para a conferência.

## Pendências externas

Mascaramento do tíquete e de identificadores por perfil depende da [06C](SPEC-06C-perfis-na-interface.md). Ambientes `homologacao` e `producao` seguem fora da API pública até a [06B](SPEC-06B-homologacao.md).

## Passagem para a próxima etapa

Leitura local estável para a interface de sincronização e para a conciliação consumirem lotes e fatos RFB sem tocar na Receita.

**Próximas entregas que usam este resultado.** [04A · Conciliar débito de saída até o documento](SPEC-04A-motor-debitos.md) · [05A · Demonstrar o percurso do analista no navegador](SPEC-05A-tela-piloto.md).
