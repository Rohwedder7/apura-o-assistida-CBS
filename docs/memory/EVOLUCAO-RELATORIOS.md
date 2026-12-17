# Evolução dos relatórios, indicadores e dashboards

> **Regra de atualização.** O Build atualiza este arquivo ao fim de cada fatia, só com evidência executada naquela execução (comando e resultado). Scout e Planner propõem mudanças na conversa e não editam. Nunca registre CNPJ, chave de acesso, URL, credencial ou dado fiscal. Mantenha perto de 200 linhas: resuma ou remova entradas antigas do Diário em vez de crescer. Detalhes de cada fatia ficam na SPEC; aqui fica o mapa.

- **Atualizado:** 2026-12-17
- **Commit base:** `ee89155` (anterior à 02F)
- **Próxima ação:** 02G (contratos oficiais de 11/12/2026).

## Andamento

Estados: planejada · em build · validada por software · aprovada pelo Fiscal.

| SPEC | Estado | Evidência | Pendências |
| --- | --- | --- | --- |
| [02F · versão vigente dos fatos](../specs/SPEC-02F-vigencia.md) | validada por software; regra de conflito aprovada pelo Fiscal | `snapshot.db.test.mjs` 02F (vermelho antes: 80,00 no lugar de 100,00); `test:db` 274/274; pytest 1513; web 242/242; gates de 2026-12-17 | Rótulo no navegador (U0); `fatos-rfb` sem sinal de conflito (02H) |
| 02G · contratos oficiais de 11/12/2026 | planejada | — | Páginas 1.5, situação 1.4, guia 1.2, download 1.1, URL prr |
| 02H · histórico tipado | planejada | — | Inclui conflito em `fatos-rfb` |
| 02I · integração | planejada | — | — |
| 04E · motor de indicadores | planejada | — | Confirmar com o Fiscal a fórmula do saldo líquido (ver Indicadores) |
| 05J · relatórios | planejada | — | Tabela a partir de 1280 px; DESIGN.md atualizado antes do código |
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
| 2026-12-17 | Fiscal | Saldo líquido = débitos − saldo credor apropriado (campos exatos a confirmar) | — |
| 2026-12-17 | Usuário | DARF fora por enquanto (sem emissão nem histórico) | [SPEC 07](../specs/SPEC-07-darf-opcional.md) |
| 2026-12-17 | Usuário | Webhook só com HTTPS público | — |
| 2026-12-17 | Usuário | Tabela de relatórios a partir de 1280 px, DESIGN.md atualizado antes do código (05J) | — |
| 2026-12-17 | Usuário | Recuperação de contexto atual, sem RAG semântica | — |

## Lacunas

- Fiscal ainda não aprovou as regras da 05H/05I (a regra de conflito da 02F foi aprovada) (o contexto do relatório segue `aprovacaoFiscal: NAO_APROVADA`).
- `GET /api/v1/fatos-rfb` ordena pela regra da ADR 008, mas não sinaliza empate divergente.
- O cabeça do snapshot é o último lote recebido, não a origem da versão vigente de cada fato (o lote do fato vem na linha).
- `FeedCoverage` não tem PA: a cobertura vale para o feed no escopo inteiro (05I).

## Indicadores

| Id | Fórmula | Status |
| --- | --- | --- |
| `credito_*`, `debito_*` | Soma do campo da Receita nos documentos do recorte com registro; documento ambíguo ou sem registro fica em `semValor` | Implementado (05H/05I); regra NAO_APROVADA |
| `entrada_sap_cbs`, `saida_sap_cbs` | Soma N:1 de `valorCbs` por chave; ambíguos não entram | Implementado (05H); NAO_APROVADA |
| `entrada_delta`, `saida_delta`, `apropriacao_delta` | SAP − Receita nos documentos conciliados ou divergentes | Implementado (05H); NAO_APROVADA |
| `saldo_liquido` | Definição do Fiscal: débitos − saldo credor apropriado. Proposta de campos: Σ `saldoDevedor` − Σ `naoUtilizado.saldoCredor` | Campos a confirmar antes da 04E |

## Ambientes

- **Migrations.** A 02F não tem migration. Última migration no código: `202612180001_rfb_http` (06G).
- **cbs-local.** Atualizado em 2026-12-17 (`sh scripts/cbs-real.sh up`; `/api/ready` respondeu `ready`), incluindo a 02F. Backup anterior: `~/.cbs-backups/cbs-local-pre-02F-20261217-122327.dump`.
- **Testes de banco.** Sempre no projeto descartável `cbs-test` (`compose.test.yaml`, tmpfs, porta 55432 em loopback).

## Diário

- **2026-12-17 · 02F validada por software.** Regressão vermelha antes da correção (snapshot devolvia 80,00 do arquivo antigo chegado depois, esperado 100,00). Snapshot e `rfb-facts` ordenam por `originAt DESC, versionSeq ASC`; `conflitoVersao` no snapshot; FastAPI tira o documento em conflito dos totais (`ambiguo`/`CONFLITO_VERSAO`); rótulo na web. Resultados: `test:db` 274/274, pytest 1513, web 242/242, gates `qualidade` e `seguranca` aprovados. Navegador não inspecionado (U0).
- **2026-12-17 · Memória criada.** Roadmap 02F→07 e decisões do usuário registrados.
