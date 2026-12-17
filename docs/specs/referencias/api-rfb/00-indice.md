# Índice da documentação e roteiro da harness

**Revisão da fonte:** Mapa de navegação. **Consulta:** 06/12/2026; páginas 01–10 e 16–17 revistas em 17/12/2026 ([SPEC 02G](../../SPEC-02G-contratos-11-12.md)). **Aplicação na harness:** roteiro para Scout, Planner e Build.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/) · Apuração Assistida CBS

Versões vigentes em 17/12/2026: recursos 1.5, situação 1.4, guia comum 1.2, download 1.1 e DARF 1.2 (agora assíncronas). Todas as operações têm URL de Produção Restrita em `https://api.receitafederal.gov.br/prr-apuracao-cbs/v2`. Os schemas de débito e crédito foram republicados sem nova revisão (tabela de domínio 5.1) e adotados na 02G; o banco aceita a união das tabelas para preservar o histórico.

O portal lista nove documentos diretamente. O guia e a FAQ encaminham também à operação de download. Seis páginas publicam seus schemas JSON, e o guia comum aponta para a documentação de credenciais. Cada linha abaixo abre um Markdown independente e identifica a origem oficial. Downloads de documentos aqui são fontes técnicas; nenhum dado fiscal de empresa foi consultado.

| Origem | Markdown | Fonte oficial |
| --- | --- | --- |
| Link direto do índice | [Regras comuns das solicitações assíncronas](01-fluxo-assincrono.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/guiaapiassincrona.html) |
| Link direto do índice | [Débitos de CBS por documento](02-debitos.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/debito.html) |
| Link direto do índice | [Créditos de CBS por documento e estágio](03-creditos.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/credito.html) |
| Link direto do índice | [Pagamentos que extinguem débitos do contribuinte](04-pagamentos.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/pagamentos.html) |
| Link direto do índice | [Recolhimentos como adquirente](05-recolhimentos.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/recolhimentos.html) |
| Link direto do índice | [Situação da solicitação](06-situacao.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/situacao-solicitacao.html) |
| Via guia/FAQ | [Obtenção do link e download do arquivo](07-download.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/download.html) |
| Link direto do índice | [Geração de DARF como adquirente (RAD)](08-darf-rad.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/gerar-darf-ad.html) |
| Link direto do índice | [Geração de DARF como contribuinte (PCONT)](09-darf-pcont.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/gerar-darf-contrib.html) |
| Link direto do índice | [FAQ operacional e cobertura dos dados](10-faq.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/faq.html) |
| PDF via guia comum | [Receita Integra · autenticação de produção](11-receita-integra.md) | [Abrir fonte](https://arquivos.receitafederal.gov.br/index.php/s/gn672Ad4CF8N6TK?dir=/Documentos/T%C3%A9cnicos/Receita%20Integra&openfile=true) |
| Schema vinculado ao recurso | [Schema de retorno · Débitos de CBS por documento](12-schema-debito.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/schemas/debito-retorno.schema.json) |
| Schema vinculado ao recurso | [Schema de retorno · Créditos de CBS por documento e estágio](13-schema-credito.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/schemas/credito-retorno.schema.json) |
| Schema vinculado ao recurso | [Schema de retorno · Pagamentos que extinguem débitos do contribuinte](14-schema-pagamento.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/schemas/pagamento-retorno.schema.json) |
| Schema vinculado ao recurso | [Schema de retorno · Recolhimentos como adquirente](15-schema-recolhimento.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/schemas/recolhimento-retorno.schema.json) |
| Schema vinculado ao recurso | [Schema de retorno · Geração de DARF como adquirente (RAD)](16-schema-darf-rad.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/schemas/gerar-darf-ad-retorno.schema.json) |
| Schema vinculado ao recurso | [Schema de retorno · Geração de DARF como contribuinte (PCONT)](17-schema-darf-pcont.md) | [Abrir fonte](https://docs.receitafederal.gov.br/apuracao-cbs/schemas/gerar-darf-contrib-retorno.schema.json) |


## Como usar com as SPECs existentes

Esta pasta fica em `docs/specs/referencias/api-rfb/`, ao lado das SPECs em `docs/specs/`. A [SPEC 02D](../../SPEC-02D-contrato-oficial.md) leva a aplicação ao formato aqui descrito.

| Entrega | O que ler e demonstrar |
| --- | --- |
| 02A · Abrir e acompanhar | 11 → 01 → 06 → 10. Simular renovação de token, orçamento de chamadas, persistência do tíquete e retomada. |
| 02B/02C · Importar e provar cobertura | 07, depois o guia e schema de cada feed. Conservar arquivo, hash, horários e lacunas verificadas. |
| 03A/03B + 04A · Débitos | 02 + 12. Importar itens SAP, validar raiz, PA, origem e modelo, comparar débito apurado e rastrear as linhas. |
| 04B · Créditos | 03 + 13. Comparar por estágio apenas quando houver coluna SAP equivalente e no mesmo corte. |
| 04C · Financeiro | 04 + 14 e 05 + 15. Validar DARF/sequencial, papel da empresa e tipo de vencimento antes de totalizar. |
| 07 · Guia opcional (adiada) | 08 + 16 ou 09 + 17. Fluxo assíncrono desde 11/12/2026. Tratar divergência de contrato e desfecho incerto em simulador antes de homologar. |

## Resultados dos testes documentais

Validamos oito exemplos oficiais contra os seis schemas com Python jsonschema, Draft202012Validator, verificação de formatos ligada e números lidos como Decimal.

| Exemplos | Resultado |
| --- | --- |
| Arquivos de débito, crédito, pagamento e recolhimento (4) | Os quatro passaram em seus próprios schemas. |
| Retornos de erro RAD e PCONT (2) | Ambos passaram. |
| Retornos de sucesso RAD e PCONT (2) | Ambos falharam. O exemplo usa dataMaximaPagamento; o schema fechado requer dataVencimento. |

Conferir também a diferença entre date e date-time para vencimentos. Desde a 1.2 das páginas de DARF o caminho usa CNPJ de 8 dígitos; um exemplo PCONT ainda traz 14. Em 17/12/2026 os exemplos de sucesso de DARF continuam com `dataMaximaPagamento` e os schemas com `dataVencimento`. O aceite documental não substitui teste do comportamento no ambiente autorizado.

Lacuna do `ni` de topo: o schema pede 8 dígitos, mas o arquivo de débitos da QAS veio com 14 em 16/12/2026. Por decisão do usuário para QAS e PRD, o parser aceita 14 dígitos ASCII cuja raiz seja a consultada e normaliza o valor em memória, sem alterar o arquivo bruto nem o schema. A PRD ainda não foi observada. Ver ADR 013, divergência 4.

## Primeira tarefa para os agentes

**Scout/Haiku** identifica a rota e o schema da fase e informa ambiguidades. **Planner/Sonnet** escolhe os dados SAP equivalentes, define identidade, retry e critério de cobertura. **Build/Opus** implementa no adaptador Python com persistência transacional via serviço TypeScript/Prisma e demonstra um caso válido e um inválido por entrada.

Prompt inicial: “Leia 01-fluxo-assincrono.md, 06-situacao.md e 11-receita-integra.md. Para a SPEC 02A, localize o código existente e implemente em simulador a abertura de débitos e a retomada pelo tíquete. Demonstre que a duplicação do job não cria nova consulta e que os logs ficam livres de segredos.”
