# Evolução dos relatórios, indicadores e dashboards

> **Regra de atualização.** O Build atualiza este arquivo ao fim de cada fatia, só com evidência executada naquela execução (comando e resultado). Scout e Planner propõem mudanças na conversa e não editam. Nunca registre CNPJ, chave de acesso, URL, credencial ou dado fiscal. Mantenha perto de 200 linhas: resuma ou remova entradas antigas do Diário em vez de crescer. Detalhes de cada fatia ficam na SPEC; aqui fica o mapa.

- **Atualizado:** 2026-12-18 (05M)
- **Commit base:** `ee89155` (anterior à 02F)
- **Próxima ação:** commit da 02G, 02H e 04E S0–S3 (aguarda autorização); no `cbs-local`, migrations 0018–0020, backfill com paridade zero no status e `CBS_RELATORIOS_LEITURA=paridade` sem divergência antes de `tipado`; depois 04E S4 (saldo líquido).

## Andamento

Estados: planejada · em build · validada por software · aprovada pelo Fiscal.

| SPEC | Estado | Evidência | Pendências |
| --- | --- | --- | --- |
| [02F · versão vigente dos fatos](../specs/SPEC-02F-vigencia.md) | validada por software; regra de conflito aprovada pelo Fiscal | `snapshot.db.test.mjs` 02F (vermelho antes: 80,00 no lugar de 100,00); `test:db` 274/274; pytest 1513; web 242/242; gates de 2026-12-17 | Rótulo no navegador (U0); `fatos-rfb` sem sinal de conflito (02H) |
| [02G · contratos oficiais de 11/12/2026](../specs/SPEC-02G-contratos-11-12.md) | validada por software | Regressões vermelhas antes (pytest 7+16, `syncs.db` 1, `oficial.db` 1); ver Diário para os totais finais | Reprocessamento da quarentena entregue na 02H-S4; origem 55 mudou de descrição; `codigoErro` de `EXPIRADA` não observado em QAS |
| [02H · histórico tipado](../specs/SPEC-02H-historico-tipado.md) | S0–S5 validadas por software; painel de recarga em `/receita` validado no navegador (CDP) | Regressões vermelhas antes; pytest 1664; `test:db` 313/313; gates de 2026-12-17; smoke em `cbs-smoke-02h3` (backfill e reprocessamento); web 264/264 e CDP em `cbs-ui-02h` (390/1440/1920) | ADR 019 aguarda revisão; backfill no `cbs-local`; troca de leitura vai para a 04E; reprocessamento sem botão (o status não lista as consultas elegíveis) |
| 02I · integração | planejada | — | — |
| [04E · motor de indicadores](../specs/SPEC-04E-motor-indicadores.md) | S0–S6 validadas por software; S4–S5 também no navegador (CDP); S7 planejada | S4–S6: vermelho antes (coleta Python, web e `rfbAggregate.db` na ordem de bytes); pytest 1744; persistência 398; web 269; `test:db` 319/319; gates de 2026-12-18; smoke `tipado` e `eav` em `cbs-smoke-04e`; CDP 390/1366/1440 | Paridade no `cbs-local`; S7 (teto de 50 mil na lista e nas outras ordenações, aposentadoria do EAV); vigência recalculada por página (3,3 s com 1 milhão de versões, 06H); aprovação do Fiscal do saldo líquido; troca de `snapshot`, `fatos-rfb` e cobertura ainda no EAV |
| [05J · relatórios refatorados](../specs/SPEC-05J-relatorios-refatorados.md) | validada por software e no navegador (CDP) | Regressão de ordenação vermelha antes; pytest 1590; web 251/251; gates de 2026-12-17; `smoke_relatorios` em `cbs-rel05j`; inspeção CDP em 390/768/1280/1366/1440/1920 em `cbs-rel05j-ui` | Só 1–2 linhas visíveis na carga em 1366×768; exportação de dado real depende da 06A; aprovação do Fiscal |
| [05K · créditos e fornecedores](../specs/SPEC-05K-creditos-fornecedores.md) | S1–S3 e UI validadas por software e no navegador (CDP) | Vermelho antes (coleta Python, import web, rota inexistente); pytest 1771; persistência 401; web 275; `test:db` 326/326; gates de 2026-12-18; smoke `tipado` e `eav` em `cbs-smoke-05k`; CDP 390/768/1366/1440 | Clique em grupo/faixa e Voltar não exercitados no navegador; aprovação do Fiscal das regras (NAO_APROVADA); recolhimentos no `cbs-local`; teto de 50 mil herdado (S7) |
| [05L · caixa, composição, APIs e histórico](../specs/SPEC-05L-caixa-debitos-apis.md) | F1, F2 e UI validadas por software e no navegador (CDP) | Vermelho antes (coleta Python, `rfbCaixa.db` 10/10 e validação 3/4 com as rotas do HEAD); pytest 1795; persistência 405; web 282; `test:db` 336/336; gates de 2026-12-18; smoke `tipado` e `eav` em `cbs-smoke-05l` com regressão (05H, fornecedores, 443,00, exportação); CDP 390/768/1366/1440 com clique em detalhe/histórico e Voltar | Aprovação do Fiscal das regras (NAO_APROVADA); PAGAMENTOS no `cbs-local` (não tocado); visões novas sem exportação; estados de erro das telas novas não vistos no navegador |
| [06A · segregação por empresa](../specs/SPEC-06A-acessos.md) | S1 validada por software (commit `718f9a6`) | Ver STATE (SPEC 06A · S1) | Pré-condição de dado real em dashboards e exportação cumprida no código; SSO e auditoria corporativa seguem pendentes |
| [05M · /dashboards](../specs/SPEC-05M-dashboards.md) | F1–F3 validadas por software e no navegador (CDP) | Vermelho antes (coleta Python e import web); pytest 1895; web 295; gates de 2026-12-18; smoke `tipado` e `eav` em `cbs-smoke-05m` (série/fornecedores/conciliação 74–111 ms); CDP 30 combinações (6 abas × 5 larguras) com drill, histórico e Voltar | Aprovação do Fiscal das regras (NAO_APROVADA); estados de erro e ambiente real com dados não vistos no navegador; commit |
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
| `saldo_liquido` | Σ `saldoDevedor` dos débitos − Σ `naoUtilizado.saldoCredor` dos créditos, na versão vigente e no mesmo corte; pagamentos e extintos não são descontados de novo; `pedidoRessarcimento` fora; documento em conflito sai inteiro; positivo = a pagar; cobertura incompleta = mostrado com aviso e memória se há dado nos dois feeds, `indisponivel` só se um feed estiver sem dado | Definida pelo Fiscal em 2026-12-17 (detalhes de cobertura e sinal adotados em 2026-12-18 pela instrução "Siga o desenvolvimento", revisáveis); declarada no dicionário (04E S0); implementar na S4 |

## Ambientes

- **Migrations.** Última migration no código: `202612200002_rfb_jobs_historico` (02H-S3, CHECK dos jobs do histórico; `rollback-0020.sql` antes do 0019, que vem antes do 0018). `cbs-local` ainda sem a 0018, a 0019 e a 0020.
- **cbs-local.** Atualizado em 2026-12-17 com a 02F e a 05J (`sh scripts/cbs-real.sh up`; `/api/ready` respondeu `ready`). Backup anterior à 05J: `~/.cbs-backups/cbs-local-pre-05J-20261217-140552.dump`.
- **Testes de banco.** Sempre no projeto descartável `cbs-test` (`compose.test.yaml`, tmpfs, porta 55432 em loopback).

## Diário

- **2026-12-18 · 05M validada por software e no navegador.** `/dashboards` com seis abas (Visão geral, Créditos, Fornecedores, Débitos, Conciliação, Integrações) e três rotas GET (`dashboard/serie`, `/fornecedores`, `/conciliacao`) calculadas no FastAPI; filtro `estagioApropriacao`; drill por funções de estado para `/relatorios`; vínculos lidos uma vez por janela. Resultados: pytest 1895, web 295, gates aprovados, smoke `tipado` e `eav` em `cbs-smoke-05m` (derrubado), CDP 390/768/1366/1440/1920 sem rolagem horizontal nem erro de console.

- **2026-12-18 · 05L validada por software e no navegador.** Visão Caixa (pagamentos e recolhimentos por composição de DARF vigente, rota interna `darf-lines` com `DISTINCT ON`, valores informados, linha que não fecha sinalizada, perspectivas nunca somadas), visão APIs (rota `feeds`: cobertura, consulta, ingestão, histórico e desvios por feed), Composição dos débitos por origem e modelo (Σ = resumo, zeros omitidos marcados) e histórico do documento no drawer (rota `versions`); fixture `rfb-pagamentos.json` no simulador e na carga; `MOTOR_VERSAO = 05l-f2.1`. Resultados: pytest 1795, persistência 405, web 282, `test:db` 336/336, gates aprovados, smoke `tipado` e `eav` em `cbs-smoke-05l` (derrubado), CDP 390/768/1366/1440 sem rolagem horizontal nem erro de console.
- **2026-12-18 · 05K validada por software e no navegador.** Seções da visão Créditos na URL; fornecedor por recolhimento (`niFornecedor` por `chaveDFE`, rota interna `supplier-links` somente leitura, sem migration) com precedência sobre SAP e chave e divergências marcadas; por fornecedor, por idade (`CBS_AGING_FAIXAS`) e evolução no mesmo corte; `somentePositivo`, `grupoFornecedor` e `idadeFaixa` na lista e na exportação; `MOTOR_VERSAO = 05k-s3.1`. Resultados: pytest 1771, persistência 401, web 275, `test:db` 326/326, gates aprovados, smoke `tipado` e `eav` em `cbs-smoke-05k` (derrubado), CDP 390/768/1366/1440 sem rolagem horizontal nem erro de console.

- **2026-12-18 · 04E S4–S6 validadas por software (S4–S5 também no navegador).** Saldo líquido do período na visão Saldo (Σ saldo devedor − Σ saldo credor, mesmos documentos e corte; período inteiro; indisponível só com um feed sem dado; memória de cálculo; `NAO_APROVADA`); `GET /relatorios/posicao` (até 12 PAs no mesmo corte, estoque e movimento nunca somados, sem total); exportação contínua na leitura tipada pela chave, sem teto e com memória limitada (EAV e outras ordenações mantêm o teto até a S7); `/rows` por chave em ordem de bytes. Cenário 05H: 573,00 − 130,00 = 443,00 a pagar nas duas leituras. Resultados: pytest 1744, persistência 398, web 269, `test:db` 319/319, gates aprovados (0 achados em 1104 caminhos), smoke `tipado` e `eav` em `cbs-smoke-04e` (derrubado), CDP 390/1366/1440 sem rolagem horizontal nem erro de console. Página por chave com 1 milhão de versões: 3,3 s (sem otimização; 06H).
- **2026-12-18 · 04E S0–S3 validadas por software.** Dicionário único de métricas (sem mudança de números); agregação e lista tipadas na persistência com a vigência D7 e conflito por documento; leitura dos relatórios selecionável (`eav` padrão, `tipado`, `paridade`) com 503 `HISTORICO_PENDENTE` e log de paridade só com contagens e IDs. Volume: agregação 486 ms (200 mil versões) e 3.739 ms (1 milhão), sem índice novo. Resultados: pytest 1718, persistência 398, `test:db` 318/318, gates aprovados, smoke `tipado` e `paridade` aprovados em `cbs-smoke-04e` (derrubado).
- **2026-12-17 · Painel do histórico (02H, U1) e teste instável da 05J.** `/receita` mostra a situação do histórico tipado por ambiente e matriz e pede a recarga com confirmação pela raiz (sem contato com a Receita); arquivo ausente ou adulterado aparece em Pendências. Teste de "sem eco" deixou de procurar o valor no `correlationId` gerado (falha reproduzida com UUID fixo). Resultados: pytest 1664; web 264/264; gates aprovados; CDP em `cbs-ui-02h` (390/1440/1920, recarga 202, pendências `BRUTO_AUSENTE` e `HASH_DIVERGENTE`; derrubado).
- **2026-12-17 · 02H S3–S5 validadas por software.** Backfill por job com schemas anteriores vendorizados (paridade contra os fatos do lote, `knownAt = capturedAt`), reprocessamento da quarentena sem Receita (lease do job, lacuna preservada no corte anterior, evento fora do monitoramento) e leitura tipada vigente interna equivalente ao snapshot; migration 0020; ADR 019 (proposta). Resultados: vermelhos antes (11/11 `historico.db`, coleta Python); pytest 1664; persistência 393; `test:db` 313/313; gates aprovados (0 achados em 1087 caminhos); smoke em `cbs-smoke-02h3` (derrubado). Relatórios continuam no EAV.
- **2026-12-17 · 02H S0–S2 validadas por software.** `conflitoVersao` em `fatos-rfb`; histórico tipado gravado com paridade na promoção (migration 0019, drift de ingestão, corpo 16 MiB); parser e worker com escrita dupla e flag `CBS_RFB_HISTORICO_TIPADO`. Leitura continua no EAV (troca na 04E). Resultados: pytest 1643, persistência 393, `test:db` 300/300, `smoke_rfb` aprovado em `cbs-smoke-02h` (derrubado); gates na mesma execução.
- **2026-12-17 · 02G · schemas de débito/crédito adotados (opção A).** sha256 republicados conferidos em novo download e copiados byte a byte; MANIFEST (página 1.5); `schemaVersion` novo; união antiga+nova na fronteira e no banco (migration aditiva `202612190001`, `rollback-0018.sql`, readiness). Regressões vermelhas antes (pytest 16, `oficial.db` 1). Resultados finais: pytest 1627; `test:db` 278/278 em `cbs-test` (derrubado); `verify.py`; `gate qualidade` (pytest 1627, persistência 393, web 251) e `gate seguranca` (0 achados em 1071 caminhos) aprovados; `smoke_rfb` aprovado em `cbs-smoke-02g` reconstruído (derrubado com `down -v`).

- **2026-12-17 · 02G validada por software (sem schemas).** `codigoErro` saneado também em `EXPIRADA` (cliente, worker, `SITUACAO_EXPIRADA` com `remoteErrorCode` opcional na persistência); simulador sem `situacao` no 201, `ERRO_INTERNO`/`EXPIRADA` na situação e `ARQUIVO_INDISPONIVEL` no 404 do link; pacote api-rfb, contrato de endpoints, conformidade, ADR 006, SPEC 07 (adiada) e CONEXAO-RFB revistos. Schemas de débito/crédito publicados divergem dos fixados: MANIFEST, hashes e `schemaVersion` intactos, aguardando decisão. Resultados: pytest 1605, `test:db` 275/275, gates aprovados, `smoke_rfb` aprovado em `cbs-smoke-02g` (derrubado).

- **2026-12-17 · 05J validada por software.** `/relatorios` refeita: filtros com chips e "Mais filtros", faixa compacta com drawer de cobertura, 4 indicadores + "Todos os indicadores", tabela densa ≥1280 px (TanStack, ordenação no servidor, rodapé = indicador), drawer de detalhe, colunas por visão no navegador e exportação CSV/XLSX só na demonstração. Contrato aditivo: `ordenar`/`direcao`, `totais`, filtros origem/modelo/série/valor/datas, `opcoes`, `exportacao`. Resultados: pytest 1590, web 251/251, gates aprovados, smoke em `cbs-rel05j` aprovado. Navegador não inspecionado (sem Chrome).
- **2026-12-17 · 05J inspecionada no navegador (CDP, Chromium headless).** Sem rolagem horizontal nas 6 larguras; tabela padrão cabe em 1280 (1127/1127) e 1366 (1213/1213); colunas e cabeçalho/rodapé fixos e opacos; drawer, Esc, Voltar e retorno de foco conferidos; console sem exceção. Um ciclo de correção (coluna fixa, larguras, compactação de indicadores e rodapé, foco). Gates reexecutados e aprovados.
- **2026-12-17 · 02F validada por software.** Regressão vermelha antes da correção (snapshot devolvia 80,00 do arquivo antigo chegado depois, esperado 100,00). Snapshot e `rfb-facts` ordenam por `originAt DESC, versionSeq ASC`; `conflitoVersao` no snapshot; FastAPI tira o documento em conflito dos totais (`ambiguo`/`CONFLITO_VERSAO`); rótulo na web. Resultados: `test:db` 274/274, pytest 1513, web 242/242, gates `qualidade` e `seguranca` aprovados. Navegador não inspecionado (U0).
- **2026-12-17 · Memória criada.** Roadmap 02F→07 e decisões do usuário registrados.
