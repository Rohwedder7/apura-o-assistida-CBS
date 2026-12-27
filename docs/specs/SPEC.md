# SPEC · Índice de desenvolvimento da Apuração Assistida CBS

Extraia o ZIP na raiz do repositório que já contém a harness. No GitHub Copilot do VS Code, comece por este índice em `docs/specs/SPEC.md` e abra a SPEC da entrega escolhida. A numeração mantém a correspondência com as fases 00–07 do starter. As letras identificam entregas menores. A ordem da tabela antecipa a primeira tela 05A para que o Fiscal possa validar o percurso completo de débito assim que o motor estiver pronto.

[Objetivos e níveis de evolução](BND.md) · [Requisitos e layout da planilha](PRD.md) · [Contrato da Receita e fontes oficiais](referencias/api-rfb/00-indice.md) · [Contratos da aplicação e persistência](referencias/contratos-do-projeto.md) · [21 testes de aceite e operação](referencias/aceite-e-operacao.md)

## Ordem de implementação

Leia a coluna **Depende de** antes de iniciar. Todas as dependências listadas se aplicam. Trilhas que compartilham apenas um pré-requisito podem avançar separadamente após seu aceite.

| SPEC | Depende de | Entrega que a próxima etapa recebe |
| --- | --- | --- |
| [00 · Reproduzir o starter e fixar a referência fiscal](SPEC-00-baseline.md) | Início | Uma demonstração local reproduzível e uma ficha do caso fiscal A–E. |
| [01A · Versionar fontes e definir o escopo de dados](SPEC-01A-persistencia.md) | 00 | Contrato de persistência privado e migrations para registrar escopo, fonte e versões. |
| [01B · Executar jobs recuperáveis](SPEC-01B-jobs.md) | 01A | Fila durável compartilhada por importação, sincronização e cálculo. |
| [02A · Abrir consultas e acompanhar o tíquete](SPEC-02A-consulta-rfb.md) | 01B | Adaptador oficial de abertura e situação com transporte simulado. |
| [02B · Baixar e validar os quatro arquivos oficiais](SPEC-02B-download-rfb.md) | 02A | Um bruto validado e um lote promovido para cada feed simulado. |
| [02C · Reconstruir histórico e declarar cobertura](SPEC-02C-cobertura.md) | 02B | Uma consulta local por matriz, PA e métrica informa cobertura e respectiva evidência. |
| [02D · Adotar o formato oficial dos arquivos e a autenticação real](SPEC-02D-contrato-oficial.md) | 02B, 02C | Parser dos quatro arquivos no formato publicado pela Receita, schemas oficiais fixados por hash e provedor de token real desligado por padrão. |
| [02E · Ler sincronizações, lotes e fatos da Receita já gravados](SPEC-02E-leitura-rfb.md) | 02D | Quatro leituras locais (sincronizações, lotes RFB, fatos do lote e última versão conhecida), só demo, sem escrita nem chamada à Receita. |
| [02F · Eleger a versão vigente dos fatos da Receita pela data de atualização](SPEC-02F-vigencia.md) | 02E, 05I | Relatórios e última versão elegem o fato pelo maior `originAt` (ADR 008); empate divergente sai ambíguo, fora dos totais. |
| [02G · Alinhar a integração aos contratos oficiais de 11/12/2026](SPEC-02G-contratos-11-12.md) | 02F, 02D, 06F | `codigoErro` saneado também em `EXPIRADA` (cliente, worker e persistência), simulador nos exemplos oficiais, schemas de débito/crédito republicados adotados (banco aceita a união das tabelas 5.1, migration aditiva) e pacote api-rfb revisado. |
| [02H · Guardar o histórico tipado dos arquivos da Receita](SPEC-02H-historico-tipado.md) | 02G, 02F, 02D | Tabelas tipadas append-only por registro (débito, crédito, DARF, composição) gravadas com paridade na promoção, drift de schema, conflito em `fatos-rfb`; backfill pelos schemas do lote, reprocessamento da quarentena sem Receita e leitura tipada vigente interna (S3–S5, ADR 019). Troca da leitura dos relatórios fica na 04E. |
| [04E · Motor de indicadores fiscais sobre o histórico tipado](SPEC-04E-motor-indicadores.md) | 02H, 05J | Dicionário único de métricas na FastAPI, agregação e lista tipadas somente leitura na persistência (vigência D7, keyset) e troca da leitura dos relatórios com modo de paridade (`CBS_RELATORIOS_LEITURA`); saldo líquido, posição por competência e exportação contínua tipada (S4–S6); remoção do teto e aposentadoria do EAV na S7. |
| [03A · Ler, mapear e pré-validar CSV e Excel](SPEC-03A-leitura-sap.md) | 01B | Envio de arquivo com prévia e diagnóstico por aba, linha e coluna. |
| [03B · Confirmar, corrigir e substituir lote SAP](SPEC-03B-promocao-sap.md) | 03A | Lote SAP confirmado com totais, abrangência e origem de cada fato. |
| [03C · Importar as notas do SAP com arquivo modelo](SPEC-03C-importacao-sap-modelo.md) | 03A, 03B | Planilha modelo para baixar em `/importacoes` (F1); código SAP por matriz (F2); envio com prévia e erros (F3); confirmação do lote pela tela (F4). |
| [04A · Conciliar débito de saída até o documento](SPEC-04A-motor-debitos.md) | 02C, 03B | Primeiro run auditável de comparação documental. |
| [05A · Demonstrar o percurso do analista no navegador](SPEC-05A-tela-piloto.md) | 04A | Primeira entrega utilizável de débito com dados sintéticos em Docker. |
| [04B · Separar créditos por estágio](SPEC-04B-creditos.md) | 04A | Comparadores independentes de apuração, apropriação, utilização e saldo. |
| [04C · Conciliar pagamentos e recolhimentos por composição](SPEC-04C-financeiro.md) | 04A | Visão financeira por DARF, sequencial e perspectiva RAD/PCONT. |
| [04D · Tratar divergências e revisar o período](SPEC-04D-fechamento.md) | 04A | Fluxo de tratativas com revisão, fechamento por escopo e comparação de versões. |
| [05B · Completar a mesa fiscal e exportar evidências](SPEC-05B-dossie.md) | 05A, 04B, 04C, 04D | Mesa de trabalho com fila por responsável, filtros e exportação do run. |
| [05C · Organizar a navegação e o contexto fiscal da aplicação](SPEC-05C-shell-e-navegacao.md) | 05A | Sidebar, barra de contexto e rotas estáveis com endereço compartilhável. |
| [05D · Apresentar conciliações e relatórios com dados honestos](SPEC-05D-conciliacoes-e-relatorios.md) | 05C, 02C | Painel de conciliação sobre a fixture e cobertura real em Relatórios. |
| [05E · Reunir as configurações administrativas](SPEC-05E-configuracoes.md) | 05C | Empresas, chaves, usuários e sistema sobre as APIs existentes. |
| [05G · Painel de análise de conciliações e menu retrátil](SPEC-05G-painel-analise-conciliacoes.md) | 05C, 05D | Layout do template na análise e navegação lateral por hover. |
| [05H · Relatórios e conciliação de CBS por documento](SPEC-05H-relatorios-e-conciliacao.md) | 02D, 04A, 04B, 05D | `/relatorios` com quatro visões, filtros, corte, cobertura e percurso do indicador ao documento, sobre cenário sintético. |
| [05I · Relatórios com a Receita lida do banco](SPEC-05I-relatorios-fonte-receita-banco.md) | 05H, 02C, 02D | Visões de `/relatorios` lendo a Receita gravada no banco, com procedência persistida; SAP segue sintético. |
| [05J · Relatórios refatorados: tabela, ordenação, filtros, colunas e exportação](SPEC-05J-relatorios-refatorados.md) | 05I, 02F | `/relatorios` com tabela densa, ordenação e totais no servidor, filtros com chips, colunas configuráveis, drawer e exportação CSV/XLSX só na demonstração. |
| [05K · Créditos por seção, fornecedor, idade e evolução](SPEC-05K-creditos-fornecedores.md) | 04E, 05J, 02H | Seções da visão Créditos na URL, identificação do fornecedor pelos recolhimentos (`niFornecedor` por `chaveDFE`) com precedência sobre SAP e chave, agregação por fornecedor e por idade e evolução por PA no mesmo corte; sem migration, gráfico ou DARF. |
| [05L · Caixa, composição dos débitos, APIs e histórico do documento](SPEC-05L-caixa-debitos-apis.md) | 05K, 02H, 04E | Visão Caixa (pagamentos e recolhimentos por composição de DARF vigente, valores informados e linhas que não fecham), visão APIs (cobertura, consulta, ingestão e pendências dos quatro feeds), composição dos débitos por origem e modelo e histórico de versões do documento; sem migration, gráfico ou emissão de DARF. |
| [05M · Dashboards](SPEC-05M-dashboards.md) | 05L, 04E, 06A | Rota `/dashboards` com séries por PA, comparação com o mês anterior, fornecedores (ranking, concentração, matriz e aging), conciliação e integrações; tudo calculado pelo FastAPI, com drill para `/relatorios`; sem migration, token ou motion novos. |
| [06A · Segregar matrizes, perfis e credenciais](SPEC-06A-acessos.md) | 05E, 05J | Controle corporativo de identidade, autorização de objetos e operações administrativas. |
| [06C · Refletir perfis e permissões na interface](SPEC-06C-perfis-na-interface.md) | 05E, 06A | Navegação, ações e rotas diretas coerentes com o perfil, sem substituir o servidor. |
| [06D · Cofre de credenciais e primeira consulta real](SPEC-06D-cofre-e-consulta-real.md) | 02D, 05E | Credencial no cofre e consulta em produção disparada pelo usuário; risco aceito antes da 06A/06B. |
| [06E · Produção Restrita (QAS) e visualização dos dados](SPEC-06E-producao-restrita.md) | 06D, 05I | Ambiente da Receita na implantação (QAS padrão), dados QAS em /relatorios e simulador fora das empresas cadastradas. |
| [06F · Ambiente da Receita, endereços, eventos e monitoramento](SPEC-06F-ambiente-e-endpoints.md) | 06D, 06E | Ambiente QAS/PRD e endereços no banco (versões imutáveis), eventos estruturados, monitoramento e relatório de operação. |
| [06G · Código HTTP da Receita e trilha de auditoria por consulta](SPEC-06G-auditoria-consultas.md) | 06F | Código HTTP da última resposta e motivo em cada evento da Receita; trilha de auditoria por consulta em /receita. |
| [06H · Desempenho dos relatórios em volume](SPEC-06H-desempenho.md) | 04E, 05M, 06A | Medição ponta a ponta pelo nginx com até 100 mil documentos por feed e PA (`harness/perf_relatorios.py`), exportação contínua sem 504 nem bloqueio do event loop; página por chave, cache do relatório montado e corte de relógio fora da chave (F3–F5), com `/resumo` de 100 mil documentos por feed abaixo de 15 s a frio na leitura tipada; F2 (tipado como padrão) e F6 (restauração) pendentes. |
| [06I · Consulta real de Pagamentos e Recolhimentos](SPEC-06I-feeds-financeiros-reais.md) | 06F, 06H, 05L, 05K | `/receita` abre consulta real dos quatro feeds, em QAS e Produção (QAS continua o ambiente ativo); log de acesso do nginx sem query string. Homologação em QAS pendente. |
| [06B · Homologar, restaurar e liberar a operação](SPEC-06B-homologacao.md) | 06A | Decisão de liberação fiscal e técnica documentada para o escopo efetivamente testado. |
| [07 · Avaliar emissão futura de DARF](SPEC-07-darf-opcional.md) | 06B | Decisão separada sobre geração de guias RAD/PCONT. |

**Contrato da Receita.** A aplicação consome a API descrita em [referencias/api-rfb](referencias/api-rfb/00-indice.md), que prevalece sobre qualquer resumo local. Desde a [02D](SPEC-02D-contrato-oficial.md), parser, simulador e autenticação seguem o formato oficial, ainda sem homologação com a Receita. O motor da 04A opera sobre entrada sintética própria e ainda não lê os fatos oficiais. O que cada regra tem de implementação está em [conformidade](referencias/conformidade-api-rfb.md).

## Marcos e decisão de avanço

| Marco | Demonstração que autoriza avançar |
| --- | --- |
| N0 · Cenário fiscal | 00 reproduz o starter e o time conhece o resultado esperado do caso A–E. |
| N1 · Fontes verificáveis | 01A/01B sustentam as duas trilhas. 02A–02C produzem lotes oficiais simulados e histórico de cobertura. 03A/03B produzem planilha normalizada e confirmada. |
| N2 · Piloto de débito | 04A + 05A permitem subir a planilha, confrontar por documento, abrir uma diferença e conferir a evidência de ambas as fontes no navegador. |
| N3 · Operação completa no Docker local | 04B–04D + 05B acrescentam créditos, financeiro, fila de tratativas, revisão e dossiê. A aceitação é feita por métrica habilitada, corte e escopo. |
| N4 · Operação corporativa | 06A + 06B comprovam isolamento, desempenho, restauração e homologação com SAP real e acesso autorizado à Receita. |
| N5 · Extensão opcional | 07 avalia a emissão de DARF em processo próprio. O produto de consulta e conciliação está completo no escopo corporativo em N4. |

## Como usar os agentes

1. **Scout · Haiku.** Forneça este índice e a SPEC selecionada. Peça caminhos existentes, contratos a reutilizar, estado dos pré-requisitos e lacunas que exigem validação fiscal.
2. **Planner · Sonnet.** Forneça o levantamento e a mesma SPEC. Peça o plano de implementação restrito à entrega, com teste positivo, teste de falha, estratégia de recuperação e evidência de aceite.
3. **Build · Opus.** Forneça o plano aceito e a SPEC. Peça a implementação pela entrada normal do produto e os testes correspondentes. Execute os gates de qualidade e segurança descritos na referência de operação.
4. **Registre a passagem.** Em `docs/memory/STATE.md`, registre ID, commit, ambiente, testes executados e resultado, evidência sintética, pendências, responsável e SPEC liberada. Uma falha de acesso externo deve ficar distinguível de uma falha no cálculo.

**Primeiro prompt para copiar no Scout**

> Abra docs/specs/SPEC.md e siga a SPEC 00. Compare o starter com o caso A–E do PRD. Indique os arquivos e comandos existentes, as lacunas para a primeira conciliação e o critério verificável de saída da fase. Entregue ao Planner a lista de evidências e dependências da 01A.

## Convenções do projeto

O backend fiscal é Python/FastAPI. A persistência passa pelo serviço TypeScript com Prisma e PostgreSQL. React/TypeScript, shadcn, TanStack Table e Recharts sustentam a mesa fiscal. Usar Docker local e dados sintéticos no MVP. A equipe fiscal homologa a semântica das colunas reais do SAP e a abrangência dos extratos antes do piloto corporativo. As páginas da V360 citadas no BND orientam o tratamento de exceções. Para o contrato externo, prevalece a documentação oficial da Receita indicada nas referências.

Cada SPEC aponta os RF e AT aos quais contribui. Um teste compartilhado pode ser construído em partes. Por exemplo, a tela inicial da 05A comprova navegação, enquanto a 05B completa o cenário AT-20 com registro da causa. O aceite global de cada teste segue a respectiva linha da matriz.
