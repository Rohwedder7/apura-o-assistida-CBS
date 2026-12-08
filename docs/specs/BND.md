# BND · Necessidades de negócio da conciliação de CBS

**Produto** Apuração Assistida CBS · **Versão** 1.0 · **Data de referência** 04/12/2026 · **Status** especificação para desenvolvimento e homologação fiscal. Neste projeto, BND significa *Business Needs Document*. O [PRD](PRD.md) define a experiência e as regras. A [SPEC](SPEC.md) transforma as decisões em entregas testáveis.

## 1. Decisão que o produto precisa sustentar

Para cada matriz, período de apuração (PA) e métrica de CBS, o analista precisa responder: “O que a empresa registrou no SAP? O que a Receita registrou até o corte? Quais diferenças posso explicar e quais exigem ação antes da revisão do período?”. O entregável operacional é uma relação de documentos conciliados e exceções com origem demonstrável, acompanhada por totais, cobertura, responsáveis e evidências.

Uma diferença pode refletir valor, data de corte, granularidade ou natureza do lançamento. Por exemplo, R$ 100,00 de crédito apurado e R$ 60,00 de crédito apropriado são duas informações distintas sobre o mesmo documento. Se a planilha traz apenas o valor apurado, comparar os R$ 100,00 com o apropriado produziria uma divergência artificial. O produto deve mostrar o valor apropriado como informação da Receita e indicar qual coluna interna permitiria conciliá-lo.

## 2. Escopo e decisões já tomadas

| Tema | Decisão de negócio |
| --- | --- |
| Origem interna | O analista exporta do SAP e sobe XLSX ou CSV na aplicação. A extração direta do SAP pode ser avaliada após o piloto. |
| Origem externa | Serviço de consulta da Apuração Assistida CBS. A documentação técnica da Receita governa campos, autenticação e limites. O pacote local [referencias/api-rfb](referencias/api-rfb/00-indice.md) é a fonte que a aplicação consome. |
| Unidade de trabalho | Empresa/matriz, PA, natureza, documento e métrica. Filial é atributo de rastreabilidade quando houver evidência. |
| Primeira entrega vertical | Confrontar débito apurado de saída, começando por documentos de origem normal e correspondência inequívoca. |
| Evolução funcional | Créditos de entrada por estágio, pagamentos e recolhimentos por composição, fila de tratativas, relatório e revisão de período. |
| Ambiente inicial | Docker local e dados sintéticos. Uso corporativo com dados reais requer ambiente autorizado e controle de acesso adequado. |
| Tecnologia e agentes | Backend Python/FastAPI, persistência por serviço TypeScript/Prisma e PostgreSQL, frontend React/TypeScript com shadcn. Scout/Haiku, Planner/Sonnet e Build/Opus no Copilot. |
| Escopo posterior | Emissão de DARF RAD/PCONT tem fase própria de decisão. Pagamento bancário, lançamentos automáticos no ERP, transmissão fiscal, IBS e contato automático com terceiros exigem projeto ou autorização específicos. |

## 3. Necessidades rastreáveis

| ID | Necessidade | Consequência se ausente | Evidência de atendimento |
| --- | --- | --- | --- |
| BN-01 | Saber qual arquivo interno representa o escopo e o corte | Um extrato incompleto pode parecer um fechamento completo | Lote com hash, layout, linhas, rejeições, totais e declaração de abrangência |
| BN-02 | Obter e preservar as alterações publicadas pela Receita | A equipe perde histórico ou confunde consulta vazia com mês sem movimento | Tíquete → arquivo → versões → cobertura por recurso e matriz |
| BN-03 | Comparar valores fiscalmente equivalentes | Crédito, saldo e extinção podem ser somados ou confrontados indevidamente | Matriz de métricas aprovada, regra identificável e amostra revisada |
| BN-04 | Identificar e priorizar diferenças explicáveis | O mesmo documento é investigado várias vezes | Motivo, exposição, responsável, histórico e ligação com a fonte |
| BN-05 | Reproduzir a conclusão do fechamento | Atualizações posteriores podem apagar a visão que sustentou a decisão | Relatório com versão do corte, regras, arquivos, exceções e aceite |
| BN-06 | Operar com acesso segregado por empresa e função | Dados fiscais ficam visíveis fora do escopo e decisões perdem autoria | Testes de isolamento, registro de ação, retenção e restauração verificadas |
| BN-07 | Medir esforço e cobertura com denominadores conhecidos | Ganho estimado pode mascarar omissões | Baseline do processo atual, KPIs por matriz/PA e comparativo após piloto |

## 4. Fluxo do fechamento proposto

1. **Preparar.** Fiscal escolhe a matriz e o PA, identifica a origem do extrato, filtros de filial, natureza, moeda e corte. Uma segunda pessoa consegue reproduzir a extração pelas instruções registradas.
2. **Importar.** Operador envia o arquivo, valida a prévia e corrige linhas inelegíveis. Confirma o lote e sua abrangência. Totais brutos, elegíveis e rejeitados permanecem explicáveis.
3. **Capturar.** O serviço consulta os recursos autorizados, baixa os arquivos, valida cada retorno e mantém as versões. A tela distingue a data/hora de captura do PA dos lançamentos.
4. **Confrontar.** O sistema seleciona versões compatíveis com o corte e compara grandezas homologadas. Falta de cobertura gera investigação de fonte. Ambiguidade de chave gera investigação de identidade.
5. **Tratar.** Fiscal compara lado a lado as fontes, atribui responsável e registra medida. Correção no SAP é comprovada mediante novo extrato. Uma justificativa documenta o achado e preserva a diferença originalmente calculada.
6. **Revisar.** Revisor confere cobertura, totais e exceções. Uma pendência aceita exige motivo e evidência. O aceite é um ato interno. Uma alteração tardia sinaliza necessidade de revisão e preserva a versão encerrada.
7. **Auditar.** Auditor reconstitui o que era conhecido na data do corte e consulta a decisão tomada, o autor, a justificativa e as versões subsequentes.

## 5. Referência funcional V360

A V360 divulga acompanhamento de créditos e débitos por documento, confronto com a Receita e operação ao lado do ERP. Seu material público sobre divergências também descreve roteamento por responsável e acompanhamento antes do fechamento. A aplicação CBS deve aproveitar esses problemas de negócio com interface e implementação próprias. [V360 Apuração Assistida](https://v360.io/solucoes/v360-apuracao-assistida/) · [V360 sobre tratativa de divergências](https://v360.io/blog/divergencias-fiscais/)

| Referência observada | Decisão para o produto CBS | Como homologar |
| --- | --- | --- |
| Acompanhamento por documento | Detalhe com lado SAP, lado Receita, métrica, corte e registros de origem | Chegar do indicador de divergências à linha da planilha e ao registro oficial |
| Operação ao lado do ERP | Primeiro conector interno por upload versionado | Reimportar arquivo corrigido e comparar as versões |
| Trabalho direcionado por exceção | Fila com motivo, responsável, prioridade e prazo interno | Atribuir uma diferença e verificar sua trajetória até a revisão |
| Visibilidade de entrada e saída | Visões distintas para débitos e estágios de crédito | Mesmo documento com duas métricas exibe dois resultados explicados |
| Integrações financeiras divulgadas pelo fornecedor | Examinar pagamentos e recolhimentos como evidência de extinção; avaliar geração de guia separadamente | Conciliação de consulta funciona sem autorização de emissão |

## 6. Responsabilidades propostas

| Atividade | Executa | Aprova ou verifica | Insumo |
| --- | --- | --- | --- |
| Layout de exportação SAP por processo | Fiscal com usuário-chave SAP | Liderança fiscal | Arquivo sanitizado, significado de cada coluna e seleção do relatório |
| Equivalência de métrica, sinal e tolerância | Fiscal responsável por CBS | Revisor fiscal | Casos de venda, compra, ajuste, estorno e composição |
| Integridade do conector e recuperação | Engenharia | TI e Fiscal em homologação | Manual vigente, ambiente autorizado e retorno controlado |
| Importação, triagem e proposta de resolução | Analista fiscal do escopo | Revisor | Evidências do lote e da Receita |
| Aceite do período e reabertura | Revisor fiscal | Responsável pelo fechamento conforme governança interna | Snapshot, pendências e justificativas |
| Identidade, sigilo e retenção | TI, Segurança e responsáveis pelos dados | Governança interna | Perfil de uso real, política e testes de restauração |

## 7. Indicadores e baseline

| Indicador | Fórmula e unidade | Interpretação |
| --- | --- | --- |
| Cobertura das fontes | Escopos completos / escopos esperados por matriz, PA e métrica | Publicar numerador e denominador. Se nenhum escopo esperado foi definido, exibir “a definir”. |
| Correspondência automática | Grupos identificados inequivocamente nos dois lados / grupos elegíveis do universo consolidado | Separar grupos comparáveis, faltas unilaterais e ambíguos. |
| Conciliação exata | Grupos com igualdade exata / grupos efetivamente comparados | Informar também quantidade e valor absoluto das diferenças. |
| Exposição de valor | Soma de abs(SAP − Receita) somente de pares comparáveis, por métrica e PA | Mostrar separadamente valores unilaterais e diferenças assinadas. Evita compensação entre divergências. |
| Tempo de fechamento | Horas efetivas do time entre preparação do extrato e aceite do revisor | Registrar horas no processo atual antes do piloto e comparar escopos equivalentes. |
| Tempo de tratativa | Mediana e P90 entre abertura e resolução, por motivo | Exibir separadamente casos ainda abertos e sua antiguidade. |
| Atualidade da captura | Tempo desde o último lote oficial válido por credencial lógica e recurso | Distinguir serviço indisponível, cota esgotada e ausência de movimento. |

Responsável sugerido pelo baseline: líder fiscal do piloto. Selecionar matrizes e períodos representativos, registrar quantidades e duração da conferência manual e repetir a medição com a aplicação. Ganhos financeiros e metas de produtividade serão estabelecidos com esses dados.

## 8. Níveis de evolução e ponto de decisão

| Nível | Resultado demonstrável | Fases da SPEC | Decisão de saída |
| --- | --- | --- | --- |
| N0 · Contrato | Equipe reproduz o exemplo sintético e identifica as colunas SAP a homologar | 00 | Fiscal e Engenharia conhecem o significado de cada lado |
| N1 · Fontes | Lotes oficiais simulados e planilhas se tornam fontes versionadas, recuperáveis e verificáveis | 01–03 | Totais, cobertura e erros são demonstráveis por lote |
| N2 · Conciliação piloto | Débito apurado por documento produz resultado exato e pendências reproduzíveis | 04A e primeira tela de 05 | Fiscal valida amostras, casos negativos e soma de controle |
| N3 · Operação ampliada | Créditos e financeiro com semântica própria, workflow de exceções e fechamento interno | 04B–04D e 05 | Revisor reproduz o dossiê e aprova as métricas aplicáveis |
| N4 · Operação corporativa | Autorização por matriz, observabilidade, restauração e piloto autorizado com dados reais | 06 | TI, Segurança e Fiscal aprovam o ambiente e a operação |
| N5 · Extensão financeira opcional | Decisão formal sobre geração assistida de DARF | 07 | Patrocinador fiscal/financeiro define escopo e poderes |

## 9. Riscos e decisões abertas

| Decisão | Tratamento de partida | Evidência necessária | Limita |
| --- | --- | --- | --- |
| Qual coluna do SAP representa débito/credito comparável? | Layout canônico proposto e fixture de demonstração | Duas exportações sanitizadas, documentação do relatório, totais e validação fiscal | Aceite do layout real |
| Qual parcela da matriz está no arquivo? | Declarar filiais e recorte, admitir abrangência parcial | Relatório de controle e identificação de estabelecimentos | Classificação de ausência |
| Existe histórico suficiente no Fisco? | Marcar período com cobertura indeterminada até provar baseline e continuidade | Evidência histórica e procedimento de recuperação autorizado | Fechamento completo |
| Como tratar diferença centesimal e sinais de ajustes? | Inicialmente R$ 0,00 de tolerância; sinais por layout e origem homologados | Política fiscal por processo e casos de teste assinados | Ativação de tolerância e origens especiais |
| Quem pode usar dados reais e por quanto tempo? | Demonstração sintética em loopback | Acessos, retenção, descarte, backup e ambiente aprovados | Piloto real |
| Como obter/renovar credencial e quais escopos? | Conector autenticado inicialmente exercitado com simulador. O manual Receita Integra v1.4 indica `POST /token` por client credentials, validade de 1 hora e 2 tokens por hora ([resumo](referencias/api-rfb/11-receita-integra.md)) | Credencial de teste autorizada; escopos concedidos, formato exato da requisição, ambientes e fuso do reinício da cota diária | Primeira conexão externa |

**Critério de sucesso do produto.** A equipe fiscal consegue selecionar um resultado, demonstrar como ele foi calculado e identificar a ação ou limitação aplicável. Uma evidência ausente continua visível durante o fechamento. [Índice da Receita](https://docs.receitafederal.gov.br/apuracao-cbs/) · [FAQ da integração](https://docs.receitafederal.gov.br/apuracao-cbs/faq.html)
