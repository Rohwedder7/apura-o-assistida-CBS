# PRD · Produto de conciliação da Apuração Assistida CBS

**Versão** 1.0 · **Referência** 04/12/2026 · **Público** Fiscal, Produto, Engenharia, QA e agentes da harness. Leia o [BND](BND.md) para objetivos e o [SPEC](SPEC.md) para contratos e plano de implementação. Os limites de upload, volume e desempenho abaixo são propostas de engenharia para validar no piloto.

## 1. Experiência principal

Um analista abre a matriz e a competência, importa o extrato SAP, confirma o mapeamento de colunas, verifica a cobertura da Receita e executa o confronto. O resumo apresenta valores comparáveis e pendências. Ao selecionar uma diferença, a tela mostra a composição da planilha, o valor da Receita, a regra, o corte e a última atualização. O analista registra a causa, atribui responsável e exporta a evidência para o revisor.

A primeira fatia termina com esse percurso para débitos de saída. O mesmo mecanismo admite novas métricas somente depois que a equipe fiscal aprovar sua equivalência. O produto se inspira na operação por documento e por exceção divulgada pela V360. [Referência funcional](https://v360.io/solucoes/v360-apuracao-assistida/)

## 2. Requisitos de produto e aceite observável

| ID | Capacidade | Condição de aceite | Necessidade | Fase |
| --- | --- | --- | --- | --- |
| RF-01 | Contexto fiscal sempre visível | Cabeçalho, consultas e exportação mostram ambiente, raiz CNPJ, PA e corte com fuso | BN-01, BN-06 | 01/05 |
| RF-02 | Importar CSV e XLSX | A mesma amostra em ambos os formatos produz as mesmas linhas canônicas e valores | BN-01 | 03 |
| RF-03 | Selecionar e versionar layout | Operador escolhe aba, linha de cabeçalho, colunas e semântica; prévia evidencia cada transformação | BN-01, BN-03 | 03 |
| RF-04 | Confirmar ou corrigir lote | Há contagens, totais por métrica e erros por linha/coluna; confirmar duas vezes tem um único efeito | BN-01 | 03 |
| RF-05 | Agendar e acompanhar consulta oficial | Cada recurso exibe situação, abertura, última coleta válida, próxima ação e disponibilidade da cota de aberturas e de tokens, conforme o [contrato oficial](referencias/api-rfb/00-indice.md) | BN-02 | 02A–02D |
| RF-06 | Mostrar cobertura das duas fontes | A interface informa completude, parcialidade ou desconhecimento e apresenta a justificativa | BN-02, BN-05 | 02–05 |
| RF-07 | Conciliar débitos por documento | Valor apurado de saída é comparado com a métrica SAP aprovada, preservando linhas de composição | BN-03 | 04A |
| RF-08 | Conciliar créditos por estágio | Cada estágio tem linha, valor e regra próprios; campo SAP ausente gera “não comparável” | BN-03 | 04B |
| RF-09 | Acompanhar pagamentos e recolhimentos | Identidade de composição, perspectiva, PA, principal, multa e juros são preservados | BN-02, BN-03 | 04C |
| RF-10 | Explicar um resultado | Usuário alcança linha/aba SAP e lote/tíquete/posição oficial, regra, versões e fórmula | BN-04, BN-05 | 04A–05 |
| RF-11 | Tratar exceção | Atribuição, comentário, motivo, prazo interno e revisão aparecem em ordem cronológica | BN-04 | 04D/05 |
| RF-12 | Reprocessar e revisar | Nova fonte ou regra gera versão paralela ao resultado anterior, com diferenças identificáveis | BN-05 | 04D |
| RF-13 | Fechar período internamente | Revisor vê bloqueadores, aceita pendências permitidas, encerra versão e exporta dossiê | BN-05 | 04D/05 |
| RF-14 | Permissões e isolamento | Usuário de matriz A não consegue ler detalhe, job, download ou exportação de B | BN-06 | 06 |
| RF-15 | Medir desempenho e esforço | Baseline, denominadores e medidas do piloto estão documentados em relatório de aceite | BN-07 | 05/06 |
| RF-16 | Exportar resultados com segurança | Exportação respeita filtros e escopo, preserva chave textual e exatidão decimal e vincula o run | BN-04, BN-05 | 05 |
| RF-17 | Avaliar futura geração de guia | Somente após decisão específica, a proposta prevê aprovação e prevenção de emissão duplicada | BN-06 | 07 opcional |

## 3. Jornada de upload e contrato da planilha

**Passos.** Escolher contexto e layout → selecionar arquivo → escolher aba e cabeçalho → mapear colunas → examinar prévia e controles → corrigir ou confirmar → receber identificador do lote. Campos mapeados manualmente devem ser reaproveitáveis em uma nova versão de layout. Um mesmo cabeçalho com conteúdo ou semântica diferentes exige revisão do mapeamento.

### 3.1 Layout canônico proposto

Os nomes são internos ao produto. O usuário pode mapear cabeçalhos reais do SAP. Formatos, defaults e granularidade são propriedades do layout versionado.

| Campo canônico | Obrigatoriedade | Exemplo / validação |
| --- | --- | --- |
| cnpj_base | Obrigatório por linha ou por contexto confirmado | Texto de oito dígitos para esse contrato RFB. Preservar zero inicial. Validar coerência com estabelecimento quando informado. |
| cnpj_estabelecimento | Quando disponível ou necessário ao recorte | Texto de 14 posições no layout numérico do piloto. Identifica filial; escopo limitado a filiais afeta a cobertura. |
| competencia | Obrigatória | Aceitar MM/AAAA ou AAAA-MM conforme layout e persistir AAAA-MM. O `pa` do arquivo oficial chega como MM/AAAA e é normalizado na ingestão. Mês de emissão não substitui PA automaticamente. |
| natureza | Obrigatória por linha ou constante declarada do layout | DEBITO, CREDITO, PAGAMENTO ou RECOLHIMENTO. Saída e entrada devem ter mapeamento documentado. |
| tipo_documento, origem_rfb | Requeridos para casar débito/crédito, por campo ou regra aprovada | Códigos oficiais: `documento` (modelo 55, 57, 62, 63, 64, 65, 66, 67, 91, 92, 93, 94, 97) e `origem` (0, 20–22, 30–32, 50–55), conforme o [dicionário do schema de débito](referencias/api-rfb/12-schema-debito.md). Exemplo de piloto NF-e 55, origem normal 0. Valor fora do dicionário, ou de origem não aprovada pelo Fiscal, fica para revisão. |
| chave_documento | Obrigatória para a trilha documental | Texto integral, até 100 caracteres (limite de `chave` no schema oficial). Validar comprimento e caracteres pelo modelo aplicável. NF-e no piloto requer 44 dígitos. |
| metrica | Obrigatória por linha ou layout | DEBITO_APURADO, CREDITO_APURADO, CREDITO_APROPRIADO etc. Uma coluna por métrica também pode ser desdobrada em fatos. |
| valor, moeda | Obrigatórios por linha ou moeda declarada | Decimal em BRL. Layout BR pode trazer 1.234,56. Coluna textual em CSV e moeda explicitamente configurada. Campo vazio é ausência. |
| sinal_operacao | Conforme layout | Conservar valor original e direção. Conversão de estorno ou valor negativo só pela regra aprovada. |
| documento_sap, exercicio, empresa_sap, item_sap | Recomendados e necessários para certas agregações | Texto. Documento contábil só é único no contexto de empresa/exercício. Usar para evidência e identidade de item. |
| parceiro, data_emissao, data_lancamento | Opcionais | Auxiliam investigação; seu preenchimento não substitui a chave principal nem o PA. |
| numero_darf, sequencial, tipo_pagamento, contraparte | Condicionais na trilha financeira | Texto para número DARF, sequência de composição segundo schema, tipo e perspectiva; exigir conforme o layout financeiro. |
| arquivo, aba, linha, coluna, layout_versao | Gerados pela aplicação | Guardar referência estável para cada campo normalizado, inclusive quando uma linha gera várias métricas. |

O CSV do starter possui apenas cnpj_base, competencia, chave e cbs_valor. Para reutilizá-lo em um teste, escolher layout sintético de saída normal e declarar as constantes de natureza, modelo, origem, moeda e métrica. O cabeçalho do CSV não demonstra que essas constantes valem para exportações reais.

### 3.2 Qualidade, limites e rejeição

- CSV UTF-8 com BOM opcional, separador por layout, aspas e quebras de linha tratadas por parser. XLSX exige aba selecionada e leitura limitada. Rejeitar XLS, XLSM, arquivo corrompido, cabeçalho ambíguo e fórmula nos campos mapeados. Chave longa salva como número em Excel pode já ter perdido dígitos; solicitar nova exportação como texto.
- Proposta inicial por arquivo: 25 MiB recebidos, 150 MiB descompactados e 100 mil linhas de dados. Aplicar limites reais durante leitura e descompactação. Mostrar qual limite foi excedido. Os parâmetros e mudanças ficam registrados.
- Linhas vazias e rodapés só podem ser ignorados por regra explícita do layout. A prévia deve informar quantas linhas foram desconsideradas e por qual motivo. Somente converter separador decimal e escala conhecidos. Rejeitar sobreprecisão até regra fiscal aprovada.
- Padrão do MVP: erros bloqueantes impedem promoção do lote inteiro. Produzir relatório para corrigir e reenviar. Se futuramente houver importação parcial, ela requer decisão explícita, denominadores independentes e cobertura parcial.
- Reenvio do mesmo conteúdo, layout e escopo retorna o lote já conhecido. Arquivo corrigido cria nova versão. Explicitar se é substituição integral do recorte ou complemento disjunto. Sobreposição sem regra mantém os lotes em revisão.

## 4. Regras de conciliação e resultados

| Ordem | Decisão | Comportamento |
| --- | --- | --- |
| 1 | Fonte confiável e escopo válido? | Arquivo inválido fica em quarentena. Resposta de outro tíquete/matriz não participa do run. |
| 2 | Há equivalência de métrica, moeda e sinal? | Se desconhecida, NÃO_COMPARÁVEL. Manter valor disponível e razão. |
| 3 | Existe identidade única consoante o layout? | Vários candidatos ou repetição de item sem explicação geram AMBÍGUO; listar candidatos. |
| 4 | Há composição N:1 autorizada? | Somar itens distintos dentro do mesmo grupo fiscal. Preservar IDs e total de composição. |
| 5 | Há os dois valores? | Calcular delta = SAP − RFB em decimal exato. Zero → CONCILIADO; diferença → DIVERGENTE. Tolerância excepcional, se aprovada, exibe delta e classificação própria DENTRO_DA_TOLERANCIA. |
| 6 | Só um lado foi encontrado? | Classificar SÓ_SAP ou SÓ_RECEITA se a abrangência de ambos os lados para a chave estiver comprovada. Caso contrário, COBERTURA_PENDENTE com indicação do lado observado. |
| 7 | O conjunto do período admite aceite? | Resultados de pares presentes podem ser exibidos mesmo com cobertura parcial do período. O banner de cobertura continua visível e impede fechamento completo. |

A chave principal de débito/crédito inclui ambiente, matriz, PA, natureza, tipo, origem, chave do documento e métrica. Uma possível correspondência por chave em outro PA gera pista “verificar competência”. Dois registros com o mesmo valor e parceiro não autorizam conciliação automática. O estado do cálculo e o estado da tratativa são independentes.

### 4.1 Cenário homologável de débito apurado

Exemplo sintético com matriz, PA, modelo, moeda e origem iguais. Letras abreviam chaves distintas na tabela. Os testes de importação devem usar chaves sintéticas completas. SAP e RFB têm cobertura confirmada e a tolerância adotada é R$ 0,00.

| Chave | SAP | RFB | Delta | Resultado |
| --- | ---: | ---: | ---: | --- |
| A | 60,00 + 40,00, itens distintos | 100,00 | 0,00 | CONCILIADO após regra N:1 aprovada |
| B | 80,10 | 80,00 | +0,10 | DIVERGENTE |
| C | 35,00 | ausente | indefinido | SÓ_SAP |
| D | ausente | 50,00 | indefinido | SÓ_RECEITA |
| E | 20,00 | 20,00 | 0,00 | CONCILIADO |

**Controles esperados.** Cinco grupos, três pares comparáveis, dois conciliados, um divergente e dois unilaterais. Total SAP R$ 235,10, total RFB R$ 250,00. Diferença de totais −R$ 14,90. Ponte de controle: +0,10 dos pares +35,00 só SAP −50,00 só Receita = −14,90. O delta por documento unilateral permanece ausente. Se a cobertura oficial ficar desconhecida, C e D passam a COBERTURA_PENDENTE sob a regra conservadora adotada. Se o mesmo item de A se repetir, A deve ficar AMBÍGUO antes do somatório.

### 4.2 Exceções e encerramento

Fluxo da tratativa: ABERTA → EM_ANALISE → AGUARDANDO_EVIDENCIA → RESOLUCAO_PROPOSTA → RESOLVIDA. Permitir retorno a EM_ANALISE com registro do motivo. Atribuir responsável, prazo interno, código de causa e comentário. Causas iniciais: competência, valor, origem fiscal, mapeamento SAP, lote parcial, atraso de atualização, duplicidade ou diferença explicada. Ações iniciais: solicitar nova exportação, corrigir layout, aguardar próxima consulta, encaminhar para análise fiscal ou propor aceite com ressalva.

Bloquear encerramento completo se houver lacuna, ambiguidade material ou lote inválido necessário. Para exceções de valor cujo aceite seja permitido pela política, o revisor registra justificativa e evidência e o relatório identifica “fechado com ressalvas”. Um run que não alcance a cobertura necessária continua disponível como **relatório parcial**. Nova atualização para PA fechado gera alerta e proposta de revisão. Mantêm-se o run assinado internamente e os valores originais.

## 5. Telas e informação exibida

| Tela | Informação e ação principal | Estados indispensáveis |
| --- | --- | --- |
| Visão geral | Seletores de ambiente, matriz, PA e métrica; totais SAP/RFB, diferenças de pares, valores unilaterais, cobertura e atualização. Clique no indicador aplica filtro correspondente. | Inicial, vazio confirmado, parcial, dado atrasado, falha, pronto |
| Importações | Histórico, envio, mapeamento, prévia, contagens, total, erros, confirmação e substituição de lote | Recebido, validando, rejeitado, aguardando confirmação, promovido, substituído |
| Sincronizações | Recurso, tíquete mascarado conforme perfil, ETA, tentativa, último sucesso, cota e erro saneado. Ações de retomar consulta/download conforme estado. | Em fila, andamento, pronto, falhou, expirou, abertura incerta |
| Conciliações | Tabela paginada, filtro por chave, PA, natureza, métrica, situação, responsável; ordenação e detalhes. Colunas monetárias alinhadas e chaves copiáveis. | Execução, resultado anterior disponível, cobertura parcial e conclusão |
| Detalhe | Comparação lado a lado, linha SAP, caminho no retorno RFB, origem e histórico de atualizações. Mostrar 0,00 e “ausente” distintamente. | Correspondência única, candidatos ambíguos, unilateral e indisponível |
| Tratativas | Fila, atribuição, prazo, motivo, evidência e decisão revisável; filtros por idade e materialidade | Sem responsável, em análise, aguardando, proposta, resolvida |
| Fechamento/auditoria | Snapshot, versões de entrada, cobertura, pendências, aceite, histórico e exportação | Aberto, em revisão, fechado, fechado com ressalvas, revisão sugerida |

Usar shadcn, TanStack Table e Recharts no padrão do projeto. Navegação por teclado, foco após fechar o detalhe, status com texto, números com leitura em pt-BR e tabela equivalente ao gráfico. Preservar filtros, ordenação e paginação durante a investigação. Nunca truncar a chave na visão detalhada nem serializá-la numericamente na exportação.

## 6. Perfis, operação e requisitos não funcionais

- **Operador fiscal** importa, confirma, consulta e trata dentro de matrizes permitidas. **Revisor** aprova resoluções sensíveis e fecha/reabre versões. **Auditor** consulta e exporta evidências autorizadas em leitura. **Administrador técnico** gerencia credenciais e jobs por permissão específica. Registrar ações administrativas. Na demo, usar ator sintético identificado e limitar ao host local.
- **Desempenho proposto.** Testar 100 mil linhas por fonte em até dez minutos para a conciliação local, registrando CPU, memória, índices e tamanho do conjunto. Objetivo inicial P95 de dois segundos para a primeira página de 50 resultados em ambiente piloto aquecido. Medir ingestão, espera na Receita e cálculo separadamente.
- **Segurança.** Credenciais e links temporários ficam no backend. Exportação e download passam por autorização de objeto. Disponibilizar somente campos que o perfil pode acessar. Tratar controles de planilha, fórmulas, arquivos compactados, trilha e retenção na SPEC.
- **Confiabilidade.** Após reinício, um job recupera o último estado confirmado. Reenvio e duplo clique têm efeitos idempotentes. Falhas deixam resultado anterior disponível com corte explícito.
- **Métricas operacionais.** Contar jobs por recurso e estado, tempo em fila, atrasos de captura, lotes rejeitados e runs parciais. Logs identificam operação e motivo técnico via IDs internos. Evitar tags de telemetria com identificadores fiscais.

## 7. Aceite do piloto com o time fiscal

Preparar um extrato sanitizado de saídas e um de entradas, relatório de controle de cada extração, dicionário de campos e exemplos conhecidos de duplicidade, ajustes e PA. O Fiscal aprova equivalência, abrangência, sinais e tolerâncias. Engenharia demonstra os testes da SPEC, a recuperação após falha e a rastreabilidade de um documento escolhido pelo revisor. O responsável fecha o piloto quando totais e exceções são reproduzidos, lacunas permanecem visíveis e os bloqueios operacionais estão documentados. [Documentação oficial da RFB](https://docs.receitafederal.gov.br/apuracao-cbs/) · [Mapa técnico de fases e testes](SPEC.md)
