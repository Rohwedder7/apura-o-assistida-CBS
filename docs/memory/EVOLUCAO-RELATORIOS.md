# Evolução dos relatórios, indicadores e dashboards

> **Regra de atualização.** O Build atualiza este arquivo ao fim de cada fatia, só com evidência executada naquela execução (comando e resultado). Scout e Planner propõem mudanças na conversa e não editam. Nunca registre CNPJ, chave de acesso, URL, credencial ou dado fiscal. Mantenha perto de 200 linhas: resuma ou remova entradas antigas do Diário em vez de crescer. Detalhes de cada fatia ficam na SPEC; aqui fica o mapa.

- **Atualizado:** 2026-12-17
- **Commit base:** `ee89155` (anterior à 02F)
- **Próxima ação:** commit da 02G e da 02H S0–S5 (aguarda autorização); atualização do `cbs-local` (migrations 0018–0020; api, worker, rfb-worker e persistence juntos) e backfill lá com paridade zero no status; depois 04E.

## Andamento

Estados: planejada · em build · validada por software · aprovada pelo Fiscal.

| SPEC | Estado | Evidência | Pendências |
| --- | --- | --- | --- |
| [02F · versão vigente dos fatos](../specs/SPEC-02F-vigencia.md) | validada por software; regra de conflito aprovada pelo Fiscal | `snapshot.db.test.mjs` 02F (vermelho antes: 80,00 no lugar de 100,00); `test:db` 274/274; pytest 1513; web 242/242; gates de 2026-12-17 | Rótulo no navegador (U0); `fatos-rfb` sem sinal de conflito (02H) |
| [02G · contratos oficiais de 11/12/2026](../specs/SPEC-02G-contratos-11-12.md) | validada por software | Regressões vermelhas antes (pytest 7+16, `syncs.db` 1, `oficial.db` 1); ver Diário para os totais finais | Reprocessamento da quarentena entregue na 02H-S4; origem 55 mudou de descrição; `codigoErro` de `EXPIRADA` não observado em QAS |
| [02H · histórico tipado](../specs/SPEC-02H-historico-tipado.md) | S0–S5 validadas por software; painel de recarga em `/receita` validado no navegador (CDP) | Regressões vermelhas antes; pytest 1664; `test:db` 313/313; gates de 2026-12-17; smoke em `cbs-smoke-02h3` (backfill e reprocessamento); web 264/264 e CDP em `cbs-ui-02h` (390/1440/1920) | ADR 019 aguarda revisão; backfill no `cbs-local`; troca de leitura vai para a 04E; reprocessamento sem botão (o status não lista as consultas elegíveis) |
| 02I · integração | planejada | — | — |
| 04E · motor de indicadores | planejada | — | Fórmula do saldo líquido definida pelo Fiscal (ver Indicadores); inclui a troca da leitura (relatórios, snapshot, `fatos-rfb`, cobertura) para as tabelas tipadas da 02H |
| [05J · relatórios refatorados](../specs/SPEC-05J-relatorios-refatorados.md) | validada por software e no navegador (CDP) | Regressão de ordenação vermelha antes; pytest 1590; web 251/251; gates de 2026-12-17; `smoke_relatorios` em `cbs-rel05j`; inspeção CDP em 390/768/1280/1366/1440/1920 em `cbs-rel05j-ui` | Só 1–2 linhas visíveis na carga em 1366×768; exportação de dado real depende da 06A; aprovação do Fiscal |
| 05K · créditos e fornecedores | planejada | — | — |
| 05L · débitos e caixa | planejada | — | — |
| 06A · segregação por empresa | planejada | — | Pré-condição de dado real em dashboards e exportação; reordenada antes da 05M; rever a dependência atual da 05B |
| 05M · /dashboards | planejada | — | Depende da 06A |
| 04F · conciliação persistida | planejada | — | — |
| 06H · desempenho e homologação | planejada | — | — |
| 07 · DARF | adiada | — | Sem emissão nem tela de histórico DARF; números de DARF de pagamentos e recolhimentos continuam |

## Decisões

| Data | Quem | Decisão | Registro |
| --- | --- | --- | --- |
| 2026-12-17 | Usuário | Commit da 06F/06G e início pela 02F | — |
| 2026-12-17 | Usuário | Vigência pelo maior `originAt`, empate divergente ambíguo e fora dos totais | [ADR 008](../decisions/008-cobertura-fatos.md); nota na [ADR 015](../decisions/015-relatorios-receita-do-banco.md) D2 |
| 2026-12-17 | Usuário | 06A antes de qualquer dado real em dashboards e exportação | — |
| 2026-12-17 | Fiscal | Documento com versões em conflito sai inteiro dos totais | [SPEC 02F](../specs/SPEC-02F-vigencia.md) |
| 2026-12-17 | Fiscal | Commit da 02F (sem push) e início da 02G | — |
| 2026-12-17 | Usuário | Build da 02G aprovado; schema diferente = parar e informar | [SPEC 02G](../specs/SPEC-02G-contratos-11-12.md) |
| 2026-12-17 | Usuário | Opção A: adotar os schemas de débito/crédito republicados; histórico aceito pela união das tabelas | [ADR 013](../decisions/013-contrato-oficial-rfb.md) divergência 5 |
| 2026-12-17 | Fiscal | Saldo líquido = saldo devedor − saldo credor não utilizado (opção A) | Indicador `saldo_liquido` |
| 2026-12-17 | Usuário | DARF fora por enquanto (sem emissão nem histórico) | [SPEC 07](../specs/SPEC-07-darf-opcional.md) |
| 2026-12-17 | Usuário | Webhook só com HTTPS público | — |
| 2026-12-17 | Usuário | Tabela de relatórios a partir de 1280 px, DESIGN.md atualizado antes do código (05J) | — |
| 2026-12-17 | Usuário | Recuperação de contexto atual, sem RAG semântica | — |
| 2026-12-17 | Usuário | Build da 02H S0–S2 aprovado; troca da leitura para as tabelas tipadas fica na 04E | [SPEC 02H](../specs/SPEC-02H-historico-tipado.md) |

## Lacunas

- Fiscal ainda não aprovou as regras da 05H/05I (a regra de conflito da 02F foi aprovada) (o contexto do relatório segue `aprovacaoFiscal: NAO_APROVADA`).
- O cabeça do snapshot é o último lote recebido, não a origem da versão vigente de cada fato (o lote do fato vem na linha).
- `FeedCoverage` não tem PA: a cobertura vale para o feed no escopo inteiro (05I).
- Quarentena por código da tabela 1.5: reprocessável pelo bruto guardado desde a 02H-S4 (ADMIN, sem Receita). Origem 55 do débito mudou de descrição entre as tabelas (02G).
- 240 min (erro × `EXPIRADA`), fuso da cota, situação sem ETA e entrega do DARF pronto: lacunas da 02G, sem mudança de comportamento.

## Indicadores

| Id | Fórmula | Status |
| --- | --- | --- |
| `credito_*`, `debito_*` | Soma do campo da Receita nos documentos do recorte com registro; documento ambíguo ou sem registro fica em `semValor` | Implementado (05H/05I); regra NAO_APROVADA |
| `entrada_sap_cbs`, `saida_sap_cbs` | Soma N:1 de `valorCbs` por chave; ambíguos não entram | Implementado (05H); NAO_APROVADA |
| `entrada_delta`, `saida_delta`, `apropriacao_delta` | SAP − Receita nos documentos conciliados ou divergentes | Implementado (05H); NAO_APROVADA |
| `saldo_liquido` | Σ `saldoDevedor` dos débitos − Σ `naoUtilizado.saldoCredor` dos créditos, na versão vigente e no mesmo corte; pagamentos e extintos não são descontados de novo; `pedidoRessarcimento` fora; rótulo "calculado pela aplicação" com memória de cálculo e cobertura | Definida pelo Fiscal em 2026-12-17; implementar na 04E |

## Ambientes

- **Migrations.** Última migration no código: `202612200002_rfb_jobs_historico` (02H-S3, CHECK dos jobs do histórico; `rollback-0020.sql` antes do 0019, que vem antes do 0018). `cbs-local` ainda sem a 0018, a 0019 e a 0020.
- **cbs-local.** Atualizado em 2026-12-17 com a 02F e a 05J (`sh scripts/cbs-real.sh up`; `/api/ready` respondeu `ready`). Backup anterior à 05J: `~/.cbs-backups/cbs-local-pre-05J-20261217-140552.dump`.
- **Testes de banco.** Sempre no projeto descartável `cbs-test` (`compose.test.yaml`, tmpfs, porta 55432 em loopback).

## Diário

- **2026-12-17 · Painel do histórico (02H, U1) e teste instável da 05J.** `/receita` mostra a situação do histórico tipado por ambiente e matriz e pede a recarga com confirmação pela raiz (sem contato com a Receita); arquivo ausente ou adulterado aparece em Pendências. Teste de "sem eco" deixou de procurar o valor no `correlationId` gerado (falha reproduzida com UUID fixo). Resultados: pytest 1664; web 264/264; gates aprovados; CDP em `cbs-ui-02h` (390/1440/1920, recarga 202, pendências `BRUTO_AUSENTE` e `HASH_DIVERGENTE`; derrubado).
- **2026-12-17 · 02H S3–S5 validadas por software.** Backfill por job com schemas anteriores vendorizados (paridade contra os fatos do lote, `knownAt = capturedAt`), reprocessamento da quarentena sem Receita (lease do job, lacuna preservada no corte anterior, evento fora do monitoramento) e leitura tipada vigente interna equivalente ao snapshot; migration 0020; ADR 019 (proposta). Resultados: vermelhos antes (11/11 `historico.db`, coleta Python); pytest 1664; persistência 393; `test:db` 313/313; gates aprovados (0 achados em 1087 caminhos); smoke em `cbs-smoke-02h3` (derrubado). Relatórios continuam no EAV.
- **2026-12-17 · 02H S0–S2 validadas por software.** `conflitoVersao` em `fatos-rfb`; histórico tipado gravado com paridade na promoção (migration 0019, drift de ingestão, corpo 16 MiB); parser e worker com escrita dupla e flag `CBS_RFB_HISTORICO_TIPADO`. Leitura continua no EAV (troca na 04E). Resultados: pytest 1643, persistência 393, `test:db` 300/300, `smoke_rfb` aprovado em `cbs-smoke-02h` (derrubado); gates na mesma execução.
- **2026-12-17 · 02G · schemas de débito/crédito adotados (opção A).** sha256 republicados conferidos em novo download e copiados byte a byte; MANIFEST (página 1.5); `schemaVersion` novo; união antiga+nova na fronteira e no banco (migration aditiva `202612190001`, `rollback-0018.sql`, readiness). Regressões vermelhas antes (pytest 16, `oficial.db` 1). Resultados finais: pytest 1627; `test:db` 278/278 em `cbs-test` (derrubado); `verify.py`; `gate qualidade` (pytest 1627, persistência 393, web 251) e `gate seguranca` (0 achados em 1071 caminhos) aprovados; `smoke_rfb` aprovado em `cbs-smoke-02g` reconstruído (derrubado com `down -v`).

- **2026-12-17 · 02G validada por software (sem schemas).** `codigoErro` saneado também em `EXPIRADA` (cliente, worker, `SITUACAO_EXPIRADA` com `remoteErrorCode` opcional na persistência); simulador sem `situacao` no 201, `ERRO_INTERNO`/`EXPIRADA` na situação e `ARQUIVO_INDISPONIVEL` no 404 do link; pacote api-rfb, contrato de endpoints, conformidade, ADR 006, SPEC 07 (adiada) e CONEXAO-RFB revistos. Schemas de débito/crédito publicados divergem dos fixados: MANIFEST, hashes e `schemaVersion` intactos, aguardando decisão. Resultados: pytest 1605, `test:db` 275/275, gates aprovados, `smoke_rfb` aprovado em `cbs-smoke-02g` (derrubado).

- **2026-12-17 · 05J validada por software.** `/relatorios` refeita: filtros com chips e "Mais filtros", faixa compacta com drawer de cobertura, 4 indicadores + "Todos os indicadores", tabela densa ≥1280 px (TanStack, ordenação no servidor, rodapé = indicador), drawer de detalhe, colunas por visão no navegador e exportação CSV/XLSX só na demonstração. Contrato aditivo: `ordenar`/`direcao`, `totais`, filtros origem/modelo/série/valor/datas, `opcoes`, `exportacao`. Resultados: pytest 1590, web 251/251, gates aprovados, smoke em `cbs-rel05j` aprovado. Navegador não inspecionado (sem Chrome).
- **2026-12-17 · 05J inspecionada no navegador (CDP, Chromium headless).** Sem rolagem horizontal nas 6 larguras; tabela padrão cabe em 1280 (1127/1127) e 1366 (1213/1213); colunas e cabeçalho/rodapé fixos e opacos; drawer, Esc, Voltar e retorno de foco conferidos; console sem exceção. Um ciclo de correção (coluna fixa, larguras, compactação de indicadores e rodapé, foco). Gates reexecutados e aprovados.
- **2026-12-17 · 02F validada por software.** Regressão vermelha antes da correção (snapshot devolvia 80,00 do arquivo antigo chegado depois, esperado 100,00). Snapshot e `rfb-facts` ordenam por `originAt DESC, versionSeq ASC`; `conflitoVersao` no snapshot; FastAPI tira o documento em conflito dos totais (`ambiguo`/`CONFLITO_VERSAO`); rótulo na web. Resultados: `test:db` 274/274, pytest 1513, web 242/242, gates `qualidade` e `seguranca` aprovados. Navegador não inspecionado (U0).
- **2026-12-17 · Memória criada.** Roadmap 02F→07 e decisões do usuário registrados.
