# SPEC 05I · Relatórios com a Receita lida do banco e procedência "Receita Federal"

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** As visões de `/relatorios` (05H) passam a ler a Receita **do banco**, gravada pelo fluxo real de sincronização (simulador → worker → `POST /internal/v1/source-batches`), com a procedência "Receita Federal" persistida em cada lote e exibida na tela. Nenhuma rota lê a Receita de arquivo. O SAP continua sintético em arquivo (`sap-rel-1`).

**Entrada.** [05H · Relatórios por documento](SPEC-05H-relatorios-e-conciliacao.md), [02C · Fatos versionados e cobertura](SPEC-02C-cobertura.md), [02D · Contrato oficial](SPEC-02D-contrato-oficial.md) e o pacote [api-rfb](referencias/api-rfb/00-indice.md), única fonte do contrato da Receita.

**Rastreabilidade.** RF-01, RF-06, RF-07, RF-10. Evidência de software; `aprovacaoFiscal = NAO_APROVADA`. Decisões no [ADR 015](../decisions/015-relatorios-receita-do-banco.md).

**Pontos de partida no repositório.** apps/persistence/prisma/migrations/202612090001_procedencia_lote, apps/persistence/src/rfbSnapshot.ts, apps/persistence/src/batches.ts, apps/api/cbs/rfb_snapshot.py, apps/api/cbs/relatorios_fontes.py, apps/api/cbs/relatorios.py, apps/api/cbs/relatorios_api.py, apps/api/cbs/rfb_simulator.py, fixtures/rfb-simulador.demo.json, scripts/carregar_demo_relatorios.py, harness/smoke_relatorios.py, apps/web/src/pages/reports.

## Contrato desta entrega

- **Procedência persistida.** `SourceBatch.procedencia VARCHAR(24) NOT NULL DEFAULT 'RECEITA_FEDERAL'`, com `CHECK (procedencia = 'RECEITA_FEDERAL' AND origin LIKE 'RFB\_%')`. O servidor grava o valor (constante em `batches.ts`); o corpo de `/source-batches` não o aceita (400). Rótulo exibido: "Receita Federal".
- **Leituras internas, só leitura.** `GET /internal/v1/rfb-snapshot` (fatos de documento vigentes: maior `versionSeq` por `(itemKey, metric)` com `knownAt ≤ corteConhecimento`, keyset, `limit ≤ 1000`, só `emissao`/`registro` de `attributes`, lote e procedência por fato); `GET /internal/v1/rfb-snapshot/head` (lote-cabeça por feed, declaração de cobertura vigente, se há fato no PA e o corte usado, com microssegundos); `GET /internal/v1/rfb-scopes` (raiz e PAs com fato oficial). Corte no futuro = 409 `CUTOFF_IN_FUTURE`.
- **API pública (aditiva).** Contexto ganha `procedencia` (`receita`: rótulo, código e lote por feed; `sap`: "SAP (cenário sintético)") e cada lado da cobertura ganha `origem` (`PERSISTIDA_NO_BANCO` na Receita, `DECLARADA_PELO_CENARIO_SINTETICO` no SAP). O único valor alterado é `cobertura.origem`, que passa a `POR_FONTE`. Item ganha `parceiroMotivo`; registro da Receita ganha `lote`; `evidencia.receita` passa a `LOTE_PERSISTIDO_NO_BANCO` com lote, versão, captura e procedência.
- **Cobertura.** Declaração persistida vigente no corte: COMPLETA → COMPLETA; qualquer outro estado → INCOMPLETA com os motivos gravados; sem declaração → INCOMPLETA `SEM_DECLARACAO`. ENTRADA = CREDITOS, SAIDA = DEBITOS. A ingestão nunca declara COMPLETA, então notas de um lado só ficam `cobertura_pendente`; `so_receita`/`so_sap` seguem exercitados só por testes de domínio com cobertura injetada.
- **Parceiro (diretiva do usuário).** Precedência Receita (os schemas 12 e 13 não trazem parceiro) → SAP → emitente da chave. Derivação só em ENTRADA, chave de 44 dígitos, modelo 55/65 coerente com `documento`, emitente de 14 dígitos sem prefixo `000` e com raiz diferente da matriz. Sem parceiro, `parceiroMotivo` diz por quê (`SAIDA_SEM_DESTINATARIO_NA_CHAVE`, `CHAVE_FORA_DO_FORMATO_44`, `MODELO_SEM_REGRA_CONFIRMADA`, `MODELO_DIVERGENTE_DA_CHAVE`, `EMITENTE_INVALIDO_NA_CHAVE`, `EMITENTE_E_A_PROPRIA_EMPRESA`, `SAP_PARCEIROS_DIVERGENTES`).
- **Erros.** Sem lote ou sem fato no PA = 404 `RELATORIO_ESCOPO_SEM_DADOS` ("Sincronize os feeds de débitos e créditos"); persistência indisponível, contrato violado ou mais de 50 páginas = 503 `SERVICE_UNAVAILABLE`; nunca total parcial nem queda para arquivo.
- **Logs.** `relatorio_fonte resultado=… documentos=… duracao_ms=…`; nunca CNPJ, chave, valor ou hash.

## Critérios de aceite

- [ ] Migration `202612090001_procedencia_lote` aditiva, com backfill e rollback `test/fixtures/rollback-0012.sql` testados em PostgreSQL real; contagem de `SourceBatch` igual antes e depois.
- [ ] Lote `RFB_*` grava `RECEITA_FEDERAL`; corpo com `procedencia` = 400; CHECK recusa outro valor; replay do mesmo sha256 = 200 sem duplicar.
- [ ] `rfb-snapshot` devolve a versão vigente com lotes sobrepostos, respeita o corte, isola ambiente/raiz/feed/PA, pagina sem repetir nem perder e lê 20.000 fatos em menos de 2 s.
- [ ] As rotas `/api/v1/relatorios/*` leem só do banco; com o diretório de fixtures inexistente a Receita continua disponível; nenhuma resposta traz `rawRef`, `contentHash`, `attributes` ou `niConsumidor`.
- [ ] Os totais do cenário são os da 05H (505,00 crédito apurado, 633,00 débito apurado etc.); as únicas diferenças são as enumeradas no teste de caracterização.
- [ ] O simulador serve o cenário `relatorios` para 00123456 e 00999999 com o tíquete da sessão; o par sem arquivo recebe o objeto oficial vazio.
- [ ] A tela mostra "Receita Federal", o lote de cada feed com sha curto (completo no `title`), o aviso de cobertura e o texto do parceiro; `aria-pressed` alterna; foco no primeiro campo inválido.
- [ ] Gates de qualidade e segurança aprovados; smoke Docker em projeto descartável aprovado.

## Limitações registradas

- `FeedCoverage` não tem PA: a cobertura vale para o feed no escopo todo; o relatório não afirma completude por PA.
- O corte do relatório é o do lote SAP do cenário; sem cenário, é a maior captura dos lotes-cabeça. A Receita é lida "como conhecida no instante do cabeça"; o alinhamento de corte entre os lados é ressalva, não regra.
- Calendário do cenário rebaseado em −5 meses (PA 2027-01/02 → 2026-08/09; cortes 2026-09-05 e 2026-10-05) porque a persistência recusa origem no futuro; as chaves de acesso não foram alteradas (AAMM 2701 na chave).

## Pendências fiscais (fora do gate)

Derivação do parceiro pela chave (diretiva do usuário, aguarda o Fiscal), modelo 57 e outros, chave alfanumérica (fora do pacote api-rfb), parceiro de SAIDA, e as pendências da 05H. Pagamentos RAD: `batches.ts` força a perspectiva CONTRIBUINTE (registrado, não corrigido). SAP em banco fica para a fase de upload.

## Recuperação

Antes de migrar um banco com dados, `pg_dump -Fc` para fora do repositório. Rollback: `rollback-0012.sql` (remove coluna, CHECK e o registro em `_prisma_migrations`), depois a imagem anterior da persistência; último recurso, `pg_restore --clean` do dump.
