# SPEC 02F · Eleger a versão vigente dos fatos da Receita pela data de atualização

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Os relatórios e a leitura da última versão passam a eleger a versão vigente de cada fato pela mesma regra da cobertura ([ADR 008](../decisions/008-cobertura-fatos.md)): maior `originAt` entre as versões conhecidas até o corte. Empate de `originAt` com conteúdo divergente vira conflito explícito, fora dos totais.

**Entrada.** [02E · Ler sincronizações, lotes e fatos da Receita já gravados](SPEC-02E-leitura-rfb.md) e [05I · Relatórios com a Receita lida do banco](SPEC-05I-relatorios-fonte-receita-banco.md).

**Rastreabilidade.** RF-05, RF-06, ADR 008 e ADR 015 D2 (corrigida). Nenhum cenário AT novo.

**Pontos de partida no repositório.** apps/persistence/src/rfbSnapshot.ts, apps/persistence/src/rfbReads.ts, apps/api/cbs/rfb_snapshot.py, apps/api/cbs/relatorios_fontes.py, apps/api/cbs/relatorios.py, apps/api/cbs/coverage.py (`select_visible`), apps/web/src/lib/relatorios.ts.

## Por que esta entrega existe

A cobertura escolhia a versão pelo maior `originAt` (ADR 008: "um arquivo antigo que chega tarde nunca vence"), mas o snapshot dos relatórios e `rfb-facts` escolhiam pelo maior `versionSeq` (ADR 015 D2). Como toda promoção grava uma versão nova, um arquivo com `atualizacao` anterior que chegasse depois vencia no relatório e mudava totais.

## Implementação

- **Persistência (`rfb-snapshot`).** Entre as versões de `(itemKey, metric)` no escopo, feed e PA com `knownAt ≤ corte`: `ORDER BY originAt DESC, versionSeq ASC`. Uma janela por `(itemKey, metric, originAt)` compara `min(contentHash)` e `max(contentHash)`; se diferem, a linha eleita sai com `conflitoVersao = true`. O `contentHash` continua fora da resposta. Corte, cabeça, keyset e paginação não mudam.
- **Persistência (`rfb-facts`).** Mesma ordenação; formato inalterado (sem o campo de conflito).
- **FastAPI.** `SnapshotFato.conflitoVersao` é obrigatório (contrato estrito). `FonteReceitaBanco` retira todos os fatos de um documento com qualquer fato em conflito e passa as chaves em `FeedReceita.conflitos`. `construir` cria o documento sem registros da Receita, com apuração `ambiguo` / `CONFLITO_VERSAO`, sem valor da Receita nem do SAP; a apropriação herda `ambiguo`. O documento entra em `semValor` e fica fora de todo total e composição.
- **Web (U0).** Rótulo do motivo `CONFLITO_VERSAO` em `motivoLabel`.
- **Sem migration.** Rotas públicas mantêm o formato; só há um motivo novo.

## Critérios de aceite

- [x] Arquivo antigo que chega tarde não vence: com T2 = 100,00 promovido antes de T1 = 80,00, snapshot e `rfb-facts` devolvem 100,00. *Evidência: `snapshot.db.test.mjs` "02F · arquivo antigo que chega tarde não vence" (falhou com 80,00 antes da correção).*
- [x] Versão mais nova vence e o corte anterior mostra o que se sabia. *Evidência: `snapshot.db.test.mjs` "02F · versão mais nova vence".*
- [x] Empate de `originAt` com o mesmo conteúdo = uma linha (menor `versionSeq`); conteúdo divergente = `conflitoVersao`; corte anterior ao lote divergente sem conflito; versão mais nova resolve o conflito. *Evidência: `snapshot.db.test.mjs` "02F · empate de originAt".*
- [x] Documento em conflito sai `ambiguo` / `CONFLITO_VERSAO`, fora dos totais, contado como sem valor, sem estágios nem registros da Receita no detalhe; composição paginada continua fechando. *Evidência: `test_relatorios_api.py::test_02f_conflito_de_versao_e_ambiguo_fora_dos_totais_e_sem_valor`, `test_relatorios_fonte_banco.py::test_02f_*`.*
- [x] Outro ambiente ou raiz não interfere. *Evidência: `snapshot.db.test.mjs` "02F · outro ambiente ou raiz não interfere".*
- [x] Persistência indisponível no meio da leitura = 503, sem total parcial nem cache. *Evidência: `test_relatorios_api.py::test_02f_snapshot_indisponivel_depois_do_cabeca_e_503`, `test_relatorios_fonte_banco.py::test_02f_snapshot_falha_depois_do_cabeca_vira_indisponivel_sem_total_parcial`.*
- [ ] Conferência no navegador do rótulo do motivo com dados sintéticos em loopback (U0; pendente).
- [ ] Aprovação do Fiscal da regra de conflito (documento inteiro fora dos totais).

## Pendências

- `GET /api/v1/fatos-rfb` ainda não sinaliza conflito (lista a versão de menor `versionSeq` no empate). Tratar na 02H (histórico tipado).
- O cabeça (`rfb-snapshot/head`) continua sendo o lote de maior versão capturado até o corte: é a evidência do último lote recebido, não da versão vigente de cada fato (o lote de cada fato vem na linha do snapshot).

## Passagem para a próxima etapa

Cobertura, relatórios e última versão usam a mesma regra de vigência; a 02G (contratos oficiais de 11/12/2026) parte desta base.
