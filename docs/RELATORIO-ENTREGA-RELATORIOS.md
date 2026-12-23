# Relatório de entrega: Relatórios e Dashboards

**Data:** 23/12/2026 · **Para:** responsável fiscal e dono do produto · **Versão avaliada:** `67a9cba`, na linha de trabalho `feat/relatorios-conciliacao-cbs`, ainda não incorporada à versão principal.

## 1. O essencial

**Situação.** Relatórios e Dashboards estão prontos como software e foram testados com dados inventados (sintéticos). Ainda não estão liberados para decisão fiscal: nenhum ciclo completo foi homologado com a Receita e as regras de cálculo continuam marcadas como "não aprovada" no sistema.

**O que já dá para usar**

- **Demonstração:** todas as telas de Relatórios e Dashboards, inclusive a comparação Receita × SAP e a exportação para CSV e Excel.
- **QAS (ambiente de testes da Receita):** consultar créditos e ver o resultado em Relatórios. Hoje há 15 registros de créditos.
- **Cópia de segurança:** o backup completo do sistema local foi feito e restaurado com sucesso em um ambiente de teste.

**O que não está pronto**

- **Débitos reais.** Em QAS, a consulta terminou com lista vazia. Em Produção, a Receita respondeu "serviço indisponível" (HTTP 503) em 17, 18 e 23/12.
- **Saldo líquido real.** Precisa de débitos e créditos. Sem documentos de débito, a regra atual mostra "indisponível", e não zero.
- **Conciliação com SAP real.** Só existe na Demonstração.
- **Pagamentos e recolhimentos reais.** A tela de consulta à Receita só aceita Débitos e Créditos.
- **Exportação de dados reais.** Está desligada.
- **Emissão de DARF.** Foi adiada por decisão sua, em 17/12.

**O que depende de você**

1. Decidir se um arquivo vazio da Receita conta como zero (seção 8).
2. Aprovar ou corrigir as regras fiscais (seção 8).
3. Dizer se e quando a exportação real pode ser ligada.
4. Autorizar a primeira consulta de Créditos em Produção. Ela nunca foi feita.

## 2. Como ler este relatório

Quatro situações aparecem separadas, porque uma não substitui a outra:

| Situação | O que significa | Onde estamos |
| --- | --- | --- |
| **Implementado** | A função existe no sistema | Todas as visões e abas da seção 3 |
| **Validado com dados sintéticos** | Passou nos testes com dados inventados | Todas as visões e abas da seção 3 |
| **Homologado em QAS real** | Conferido e aceito com dados do ambiente de testes da Receita | **Nada.** Há consultas que funcionaram, mas nenhum aceite formal |
| **Aprovado pelo Fiscal** | Você conferiu a regra e aprovou | Só a regra de versões em conflito. A fórmula do saldo líquido foi definida por você, mas falta a aprovação final |

**Outros termos.** *PA*: período de apuração (mês). *Raiz*: os 8 primeiros dígitos do CNPJ. *Cobertura*: quanto do período já foi recebido da Receita. *SPEC*: documento que descreve cada entrega.

## 3. Cobertura: antes e depois

"Antes" é a versão principal de 08/12/2026. "Depois" é a versão avaliada.

### 3.1 Operações oficiais da Receita

| Operação | Antes | Depois | Validado com dados sintéticos | Observado na Receita real | Homologado |
| --- | --- | --- | --- | --- | --- |
| Autenticação | Pronta, mas desligada | Ligada, com a credencial guardada em cofre | Sim | Sim, pelo teste de conexão | Não |
| Débitos | Só no simulador | Consulta real em QAS e Produção | Sim | QAS: concluída, lista vazia. Produção: erro 503 em 17, 18 e 23/12 | Não |
| Créditos | Só no simulador | Consulta real em QAS e Produção | Sim | QAS: 15 registros. Produção: nunca consultada | Não |
| Pagamentos | Só no simulador | Só no simulador, agora com tela própria | Sim | Não: consulta real não liberada | Não |
| Recolhimentos | Só no simulador | Só no simulador, agora com tela própria | Sim | Não: consulta real não liberada | Não |
| Situação da consulta | Só no simulador | Também na consulta real | Sim | Sim, em QAS | Não |
| Download do arquivo | Só no simulador | Também na consulta real | Sim | Sim, em QAS | Não |
| DARF (duas operações) | Não havia | Não há: adiado | Não se aplica | Não | Não |

Em 16/12, um arquivo de débitos de QAS foi retido porque trazia o CNPJ completo no lugar da raiz. O sistema passou a aceitar esse formato, por decisão sua. Não há registro do conteúdo daquele arquivo nem de débitos de QAS com valores nos relatórios.

### 3.2 Visões de Relatórios

Antes, a página mostrava só a cobertura e uma lista de relatórios indisponíveis. As linhas abaixo estão implementadas e validadas com dados sintéticos; nenhuma foi homologada em QAS.

| Visão | Antes | O que mostra agora | Com dados reais hoje |
| --- | --- | --- | --- |
| Créditos | Indisponível | Documentos, disponíveis, pendentes, restrições, por fornecedor, por idade e evolução | QAS: sim, 15 registros. O fornecedor não pode vir dos recolhimentos, que ainda não são consultados |
| Débitos | Não havia | Documentos e composição por origem e modelo | Sem documentos |
| Saldo | Não havia | Saldo líquido com memória de cálculo e posição por mês | Indisponível enquanto não houver débitos |
| Conciliação Receita × SAP | Prévia em outra tela | Comparação por documento | Não: falta o SAP real |
| Caixa | Indisponível | Pagamentos e recolhimentos, sem somar um ao outro | Não: consulta real não liberada |
| APIs | Não havia | Última consulta, último arquivo e pendências de cada fonte | Sim |
| Detalhe do documento | Não havia | Valores, origem e histórico de versões | Só créditos de QAS |
| Exportação CSV e Excel | Não havia | Relatórios de documentos; Caixa, APIs e dashboards não exportam | Não: desligada |

Dossiê de fechamento, tratativas e conciliação de pagamentos com débitos continuam indisponíveis.

### 3.3 Dashboards

A página não existia. Hoje tem seis abas, implementadas e validadas com dados sintéticos. A maioria dos indicadores leva à lista de documentos que os compõem; a aba Integrações não tem essa ligação.

| Aba | O que mostra | Limite com dados reais |
| --- | --- | --- |
| Visão geral | Principais valores e comparação com o mês anterior | Débitos e saldo líquido sem dados |
| Créditos | Estágios, disponível × pendente e restrições | Só QAS |
| Fornecedores | Maiores fornecedores, concentração e idade | Identificação parcial, sem recolhimentos |
| Débitos | Apurado, extinto, suspenso e saldo devedor | Sem dados |
| Conciliação | Percentual conciliado e diferenças | Mostra "Sem SAP" |
| Integrações | Situação de cada fonte da Receita | Disponível |

Não há registro de inspeção dos dashboards com dados reais.

## 4. O que foi entregue

### 4.1 SPECs

| SPEC | Entrega | Situação |
| --- | --- | --- |
| 02F | Usa sempre a versão mais recente de cada documento | Validada com dados sintéticos |
| 02G | Formatos da Receita publicados em 11/12 | Validada; falta observar dois retornos de erro em QAS |
| 02H | Histórico completo dos arquivos recebidos | Validada com dados sintéticos |
| 04E | Cálculo único dos indicadores e saldo líquido | Validada; falta aposentar a leitura antiga |
| 05H e 05I | Relatórios por documento, com a Receita lida do banco | Validadas. A lista de aceite dessas SPECs não foi marcada, embora haja evidência registrada |
| 05J | Tabela, filtros, ordenação e exportação | Validada com dados sintéticos |
| 05K | Créditos por fornecedor, idade e evolução | Validada com dados sintéticos |
| 05L | Caixa, composição, APIs e histórico do documento | Validada com dados sintéticos |
| 05M | Dashboards | Validada com dados sintéticos |
| 06A | Acesso separado por empresa | Primeira parte validada; cinco critérios abertos |
| 06D e 06E | Cofre da credencial e ambiente QAS | Validadas com simulador; usadas em QAS |
| 06F e 06G | Configuração, monitoramento e trilha das consultas | Validadas; faltam as telas no navegador |
| 06H | Desempenho, backup e restauração | Validada; falta trocar a leitura no sistema local |

Dos 21 testes de aceite gerais do produto, 9 estão como "implementado", 12 como "pendente" e nenhum como "validado". Eles cobrem o produto inteiro, não só estes dois módulos.

### 4.2 Mudanças no banco (migrations)

São 10 mudanças novas, de 12 para 22:

| Mudança | Para que serve |
| --- | --- |
| `202612090001` | Registra a origem de cada arquivo |
| `202612110001` | Referência da credencial guardada no cofre |
| `202612150001` | Ambiente e endereços da Receita |
| `202612160001` | Credencial por ambiente (QAS e Produção) |
| `202612170001` | Eventos da integração |
| `202612180001` | Código de resposta da Receita em cada evento |
| `202612190001` | Novos códigos da Receita, mantendo os antigos |
| `202612200001` | Histórico completo dos arquivos |
| `202612200002` | Recarga e reprocessamento do histórico |
| `202612210001` | Acesso por empresa e trilha de acesso |

### 4.3 Áreas alteradas

Foram 353 arquivos em 19 registros de mudança (commits):

| Área | Arquivos | Conteúdo |
| --- | --- | --- |
| `apps/api` | 91 | Regras, cálculos e integração com a Receita |
| `apps/web` | 87 | Telas |
| `apps/persistence` | 77 | Banco de dados |
| `docs` | 51 | SPECs, decisões e guias |
| Demais | 47 | Verificações automáticas, dados de demonstração, formatos oficiais e configuração |

## 5. Evidências de testes

### 5.1 Executado para este relatório, em 23/12/2026

| Verificação | Resultado |
| --- | --- |
| Conferência da estrutura e dos documentos (`verify.py`) | Aprovada |
| Verificação de qualidade (`gate qualidade`) | Aprovada: 1.922 testes de regras e integração, 405 da camada de banco e 300 das telas, sem falha |
| Verificação de segurança (`gate seguranca`) | Aprovada: nenhum segredo encontrado em 1.168 arquivos e nenhuma falha conhecida nos componentes do projeto |

### 5.2 Registrado antes, não repetido agora

| Data | Verificação | Resultado registrado |
| --- | --- | --- |
| 23/12 | Testes com banco de dados real, em ambiente descartável | 345 de 345 |
| 23/12 | Percurso completo dos relatórios, nas duas formas de leitura | Aprovado |
| 23/12 | Backup e restauração com dados sintéticos | 32 tabelas, 4.921 linhas e 10 arquivos originais iguais |
| 23/12 | Backup do sistema local, restaurado em ambiente descartável | Aprovado: 32 tabelas, 568 linhas, 5 arquivos originais conferidos, 24,5 segundos |

O último resultado e as consultas à Receita citadas na seção 1 foram informados na sessão de trabalho de 23/12. Não foram refeitos para este relatório.

Não há registro de execução dos testes em servidor externo (integração contínua).

## 6. Desempenho medido

Medição de 23/12/2026 (18/12 para parte do "antes"), com volume sintético na máquina local e na **leitura nova**. Referência: 100 mil documentos por fonte e por mês.

| Operação | Antes | Depois | Meta | Resultado |
| --- | --- | --- | --- | --- |
| Primeira abertura do resumo | Falhava após 15 s | 9,79 s | 15 s | Atendida |
| Aberturas seguintes (95% delas) | Sem medida: falhava | 0,79 s em débitos; 1,31 s em créditos | 2 s | Atendida |
| Exportação de 100 mil documentos | Falhava após 15 s | 13,27 s | 5 min | Atendida |
| Dashboard de 6 meses, 4 mil documentos por mês | 9,00 s | 0,15 s; 2,41 s na primeira abertura | 5 s | Atendida |
| Dashboard de 6 meses, 20 mil documentos por mês | Falhava após 15 s | 1,03 s; 10,64 s na primeira abertura | 5 s | Atendida após a primeira abertura |
| Página da lista, com 1 milhão de versões | 3,18 s | 0,28 s | 1 s | Atendida |
| Soma geral, com 1 milhão de versões | 3,18 s | 2,1 a 3,4 s | 2 s | **Não atendida** |

**Atenção:** o sistema local ainda mostra os dados pela **leitura antiga**. Ela suporta até 4.166 créditos ou 7.142 débitos por mês; acima disso, o relatório não abre. A leitura nova suporta 100 mil por fonte e por mês.

Não foi medido o efeito de um grande volume de recolhimentos nem o desempenho com dados reais.

## 7. Verificação visual

Só o que foi registrado, sempre com dados sintéticos e em navegador automatizado. Nenhuma tela foi reinspecionada para este relatório.

| Tela | Data | Larguras (pixels) | Resultado |
| --- | --- | --- | --- |
| Relatórios, primeira versão | 09 e 10/12 | 390, 768 e 1440 | Aprovada; em 10/12, 1 de 24 itens falhou por um aviso de rede esperado. Telas refeitas depois |
| Relatórios, versão atual | 17/12 | 390 a 1920 (seis) | Aprovada. Em 1366×768, só 1 ou 2 linhas da tabela aparecem sem rolar |
| Histórico dos arquivos | 17/12 | 390, 1440 e 1920 | Aprovada |
| Saldo líquido e posição por mês | 18/12 | 390, 1366 e 1440 | Aprovada após correção |
| Créditos por fornecedor, idade e evolução | 18/12 | 390, 768, 1366 e 1440 | Aprovada após correção |
| Caixa, APIs, composição e histórico | 18/12 | 390, 768, 1366 e 1440 | Aprovada após correção |
| Acesso por empresa | 18/12 | 390, 768 e 1440 | Sem falha bloqueante |
| Dashboards, seis abas | 18/12 | 390, 768, 1366, 1440 e 1920 | 30 combinações aprovadas após correção |

**Sem verificação registrada:**

- telas de conexão, monitoramento e trilha de consultas da Receita;
- mensagens de erro e de histórico pendente nas telas novas, "Sem SAP" nos dashboards e o aviso de período acima do limite;
- leitor de tela, zoom de 200% e auditoria automática de acessibilidade.

## 8. Decisões que dependem de você

### 8.1 Arquivo vazio conta como zero?

A consulta de Débitos em QAS terminou sem erro, mas sem nenhum documento. A documentação da Receita diz que um arquivo vazio significa "sem alterações" na janela consultada. Isso não prova que não existem débitos no período.

| Opção | Efeito no saldo líquido | Risco |
| --- | --- | --- |
| **Manter como está** | Continua "indisponível" sem débitos | Um mês realmente sem débitos também fica sem saldo |
| **Contar como zero** | Passa a mostrar só os créditos, como saldo credor | Pode mostrar crédito a mais se os débitos ainda não vieram |

**Recomendação:** manter como está até existir um critério para afirmar que o período foi recebido por completo.

### 8.2 Regras fiscais

O sistema mostra "não aprovada" em todos os relatórios. O que já veio de você:

- **Versões em conflito (17/12, aprovada):** o documento sai inteiro dos totais.
- **Saldo líquido (17/12, fórmula definida):** saldo devedor menos saldo credor não utilizado. O aviso de cobertura incompleta e a leitura do sinal foram adotados depois e podem ser revistos.

Faltam sua conferência e aprovação para:

- soma de várias linhas do SAP em um documento da Receita, tolerância, sinal e estorno;
- identificação do documento pela chave e tratamento das origens;
- layout do SAP para crédito apropriado;
- identificação do fornecedor: recolhimentos, depois SAP, depois chave de acesso;
- faixas de idade do crédito (15, 30, 60 e 90 dias), contadas da emissão;
- regras de Caixa e da composição dos débitos;
- estágios de apropriação, concentração por fornecedor e percentual conciliado.

## 9. Limitações

- **Sistema local ainda em comparação.** Ele calcula pelas duas leituras e mostra a antiga. A troca depende de resolver o aviso de histórico pendente da Demonstração.
- **Correção de segurança pendente no sistema local.** Uma falha conhecida no componente `mysql2` já foi corrigida no projeto, mas os programas instalados no sistema local ainda não foram refeitos. O componente vem junto com uma ferramenta; o sistema usa outro banco, o PostgreSQL.
- **Erro 503 em Produção sem causa registrada.** Não há evidência para dizer se a origem é a Receita, o acesso ou o período.
- **Cobertura por fonte, não por mês.** O sistema ainda não consegue afirmar que um mês está completo.
- **Limites da Receita.** São 4 consultas por dia para cada fonte e 2 autenticações por hora.
- **Uso só nesta máquina.** Não há login corporativo nem implantação em servidor.
- **Backup manual.** Não há agendamento nem cópia externa automática. O cofre da credencial fica fora do backup; se for perdido, é preciso recriá-lo e cadastrar a credencial de novo.

## 10. Próximas ações

| Ordem | Ação | Responsável | Pronto quando |
| --- | --- | --- | --- |
| 1 | Decidir sobre o arquivo vazio | Fiscal | Decisão registrada |
| 2 | Resolver o aviso de histórico da Demonstração e trocar para a leitura nova | Desenvolvimento | Comparação sem diferenças e leitura nova ativa |
| 3 | Refazer os programas do sistema local com a correção do `mysql2`, com backup antes | Desenvolvimento | Sistema local atualizado e respondendo |
| 4 | Investigar o erro 503 de Débitos em Produção pela trilha da consulta e, se preciso, acionar a Receita | Desenvolvimento, com o Fiscal | Causa registrada ou consulta concluída |
| 5 | Autorizar e fazer a primeira consulta de Créditos em Produção | Fiscal | Consulta concluída e conferida |
| 6 | Conferir os 15 créditos de QAS e obter um período de QAS com débitos | Fiscal | Conferência registrada |
| 7 | Aprovar ou corrigir as regras da seção 8.2 | Fiscal | Cada regra com decisão e data |
| 8 | Fornecer um arquivo SAP sem dados sensíveis e o layout real | Fiscal e responsável pelo SAP | Layout aprovado |
| 9 | Liberar consultas reais de Pagamentos e Recolhimentos, se você priorizar | Desenvolvimento | Consulta testada em QAS |
| 10 | Homologar o ciclo completo (SPEC 06B) e só então decidir sobre exportação real | Fiscal e TI | Termo de aceite assinado |

DARF fica fora desta lista até nova decisão sua.

## 11. Fontes

[SPECs](specs/README.md) · [Estado do projeto](memory/STATE.md) · [Evolução dos relatórios](memory/EVOLUCAO-RELATORIOS.md) · [Desempenho](specs/SPEC-06H-desempenho.md) · [Conformidade com a Receita](specs/referencias/conformidade-api-rfb.md) · [Backup e restauração](BACKUP-RESTAURACAO.md) · [Conexão com a Receita](CONEXAO-RFB.md) · decisões [013](decisions/013-contrato-oficial-rfb.md), [015](decisions/015-relatorios-receita-do-banco.md), [019](decisions/019-historico-tipado-rfb.md) e [020](decisions/020-acesso-por-empresa.md)

O documento de conformidade é de 17/12 e ainda descreve a consulta real como desligada. Neste ponto, valem os registros mais recentes citados aqui.
