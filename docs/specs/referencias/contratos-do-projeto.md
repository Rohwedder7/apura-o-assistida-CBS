# Contratos da aplicação, dados e motor

[Índice](../SPEC.md)

## 2. Arquitetura e fronteiras

| Componente | Responsabilidade | Contrato de entrada/saída |
| --- | --- | --- |
| Web React/TS | Importação guiada, filtros, detalhe, workflow e exportação | API da mesma origem em /api; validar DTO; decimais como strings; identificadores textuais |
| FastAPI | Validação, autorização, casos de uso, normalização e regra fiscal | OpenAPI versionado, envelope de erro estável, IDs de correlação e idempotência |
| Worker Python | Job durável de ingestão, parsing e execução de run | Claim/lease via serviço interno; reuso da mesma camada de domínio da API |
| Serviço privado TS/Prisma | Único caminho aplicativo ao PostgreSQL; operação transacional por caso de uso | Payload validado, escopo obrigatório, paginação, bulk em lotes e compare-and-set |
| PostgreSQL | Integridade, versões, fila durável, decisões e projeções | Constraint no banco para identidade, versões e transições concorrentes; timestamps com fuso |
| Armazenamento de bruto | Evidência de origem do CSV/XLSX e JSON | Volume privado no piloto sintético; referência por ID, hash SHA-256 e retenção no corporativo |
| Cliente Receita | OAuth, abertura, situação e obtenção de link | Credencial, token e URL assinada restritos ao backend. Usar outro cliente HTTP para o download. |

O console e o dashboard leem a última projeção publicada. Um refresh do browser nunca deve abrir uma nova consulta federal. Não sobrecarregar o serviço interno com uma chamada por linha. Para importações grandes, transmitir lotes limitados e publicar um manifesto final depois da confirmação de todas as partes.

## 4. Modelo de persistência proposto

| Entidade | Campos centrais | Constraint, índice ou relação relevante |
| --- | --- | --- |
| SyncRequest existente | ambiente, referência lógica da credencial, raiz, feed, chave idempotente, ticket, estado, nextAttemptAt | Reutilizar índices existentes. Adicionar hash de entrada, leaseOwner, leaseUntil, versão de concorrência e contagem de tentativas |
| QuotaReservation | credencial, feed, dia remoto, ambiente, intenção, instante, resultado | Reserva atômica em bucket único; até quatro aberturas, somando todos os jobs do contexto |
| SourceBatch existente e Artifact | requestId, hash, schemaVersion, contagem, generatedAt, URI interna do objeto, bytes, validadoEm | Um lote válido por solicitação no baseline; distinguir tentativas/artefatos rejeitados. O URL pré-assinado não é a URI interna |
| RfbFactVersion | escopo, feed, chave lógica, PA, métrica, valor, data da origem, conhecidoEm, hash, versão e ponteiro JSON | Índice por matriz/PA/métrica/chave e corte; relação com lote; empate conflitante explícito |
| FeedCoverage | escopo, lado, universo de filiais/modelos, recurso, intervalo, estado, evidência e revisor | Histórico de declarações com validade; mudança de cobertura pode gerar novo run |
| SapLayout e MetricRule | versão, campos, locale, moeda, granularidade, equivalências, sinais, chaves, regra de agregação, tolerância e vigência | Versão imutável após uso; exigir aprovação fiscal antes de uso real |
| SapImport e SapRow | hash bruto, escopo, corte, tipo substituição/complemento, aba/linha, status, original e normalizado, identificador de item | Unicidade de lote por escopo/layout/hash e coordenada de origem no arquivo; vincular importação substituída |
| ReconciliationRun e RunInput | filtros, corte, regra, layout, evidências de cobertura, versões selecionadas, estado e resumo | Hash canônico do manifesto para repetição; congelar entradas. Publicar resultado atomicamente |
| Finding e FindingEvidence | run, chave, métrica, valor SAP, valor RFB, delta, classe, causa, IDs das linhas e fatos RFB | Índices para status, valor, PA e chave; relação N:M para composição; moeda decimal exata |
| Case e CaseEvent | identidade estável do caso, finding/run relacionado, estado, motivo, ator, atribuição, prazo e evidência | Eventos append-only. Encerramento e reabertura com controle de versão; não apagar o histórico |
| PeriodReview e AuditEvent | escopo do fechamento, run, ressalvas, assinatura interna, hash do dossiê, usuário, instante | Uma revisão vigente por escopo/PA e referência à revisão anterior; auditar leitura/exportação sensível conforme perfil |

Valores de origem podem usar NUMERIC(18,2) quando definido pelo contrato; totais precisam de precisão suficiente para o conjunto. No JSON interno, usar strings decimais com duas casas e null para ausência. No PostgreSQL, guardar instantes em timestamptz, data de arrecadação como date, vencimento com o formato original do arquivo (date ou date-time) e PA validado como campo próprio. Para data/hora sem offset, preservar texto de origem e aplicar apenas fuso homologado.

## 5. Interface interna proposta para implementação

As rotas abaixo são **da aplicação**. O starter já expõe /api/health, /api/ready e /api/demo/dashboard. Manter esses três endpoints funcionando durante a evolução.

| Método e rota proposta | Operação | Resultado e falhas relevantes |
| --- | --- | --- |
| POST /api/v1/importacoes | multipart com arquivo, layout/contexto e corte; `sap-nfe-1` (SPEC 03C) sem mapeamento e só XLSX | 202 + importId. 413 por limite; 415 por tipo; relatório de validação vinculado ao lote |
| GET /api/v1/importacoes/modelo | Planilha modelo do layout por nota (SPEC 03C), sem dado de empresa | 200 com XLSX; 401 sem sessão |
| GET /api/v1/importacoes/{id}/previa | Resumo de campos, até N linhas saneadas, totais por métrica e erros paginados | 200 com estado; 404 para objeto fora do escopo segundo política definida |
| POST /api/v1/importacoes/{id}/confirmacoes | Promover versão validada com Idempotency-Key | 200/201; 409 se versão ou dados conflitarem; 422 se bloqueio de qualidade |
| POST /api/v1/sincronizacoes | Abrir job para raiz/recurso com autorização e quota | 202 + jobId; repetição idêntica reaproveita intenção; 429 com próxima abertura elegível quando conhecida |
| GET /api/v1/sincronizacoes/{id} | Consultar o job local sem acionar nova abertura | 200 com estado, erro público, próxima tentativa e última atualização |
| GET /api/v1/cobertura | Consultar evidências por contexto, PA, lado e métrica | 200, incluindo lacunas, evidências e abrangência |
| POST /api/v1/conciliacoes | Enfileirar cálculo com corte, entradas e versão de regra | 202 + runId; 409 para conflito de idempotência; permitir run parcial identificado |
| GET /api/v1/conciliacoes/{id}/resultados | Paginação por cursor estável e filtros autorizados | 200 com resumo do escopo e cursor; número de itens distinto do total integral |
| GET /api/v1/resultados/{id} | Detalhe e evidências permitidas | 200 com valores originais/normalizados, grupos e pointer; sem credencial |
| POST /api/v1/casos/{id}/eventos | Atribuir, comentar, propor ou revisar | If-Match ou revisão esperada; 409 em edição concorrente; 403 por papel |
| POST /api/v1/conciliacoes/{id}/revisoes | Solicitar ou confirmar fechamento interno | 409 se snapshot mudou ou bloqueio de cobertura; registrar motivo e ator |
| POST /api/v1/exportacoes e GET /api/v1/exportacoes/{id} | Gerar e disponibilizar dossiê do run | 202/200, expiração interna e autorização inclusive no download |

**Contrato de erro.** Retornar code estável, message em pt-BR, correlationId, retryable e opcionalmente field/row para erro de layout. A API interna nunca propaga corpo de erro externo sem saneamento. Para idempotência persistir hash do payload canônico: mesma chave/mesmo corpo reproduz recurso; mesma chave/corpo distinto gera conflito. Validar autorização antes de devolver recurso reaproveitado.

**Exemplo de resultado de domínio** para o grupo B do PRD, dentro de um snapshot completo:

```json
{
  "runId": "run-demo-01",
  "scope": {"baseCnpj": "00123456", "pa": "2027-01", "ambiente": "demo"},
  "metrica": "DEBITO_APURADO",
  "chaveLogicaTeste": "B",
  "valorSAP": "80.10",
  "valorRFB": "80.00",
  "deltaSAPmenosRFB": "0.10",
  "statusCalculo": "DIVERGENTE",
  "statusTratativa": "ABERTA",
  "regraVersao": "debito-normal-v1",
  "evidencias": {"linhasSap": ["linha-demo-B"], "fatosRfb": ["fato-demo-B"]}
}
```

## 6. Algoritmo de confronto e controle de totais

1. Fixar manifesto de entradas e corte. Selecionar lotes SAP vigentes e versões oficiais conhecidas até o corte. Ordenar lista de IDs e versões antes do hash. Definir tipo de cobertura e ruleSetId.
2. Normalizar cada linha em um ou mais fatos por métrica, conservando a origem. Aplicar sinal e escala do layout. Separar moeda não suportada, campos inválidos, origens sem mapeamento e métricas sem comparador.
3. Na trilha documental, indexar ambos os lados pela chave composta do PRD. Na financeira, compor chave por ambiente, matriz, perspectiva/feed, tipo, numeroDARF, sequencial, PA e métrica; validar consistência da contraparte e chaveDFE quando presentes. Se a origem SAP não comportar o grão, permitir apenas agregação homologada com prova de composição; do contrário registrar NÃO_COMPARÁVEL.
4. Resolver versões e itens repetidos antes de agregar. Duplicata de linha com item/documento idêntico precisa de evidência para descarte. Repetição entre lotes corrigidos se resolve pelo manifesto e vínculo de substituição. Múltiplas linhas sem identificador de item estável exigem regra fiscal que prove a granularidade.
5. Fazer full outer join dos grupos elegíveis. Comparar pares como Decimal. Preencher unilateralidade definitiva apenas com abrangência confirmada. Gerar um finding por classe/identidade/métrica e todas as suas relações de evidência. Gerar achados de dados inválidos/ambíguos como filas próprias.
6. Gerar totais por lado, métrica, PA, moeda, estado e filtros. Demonstrar a ponte do PRD para universo comparável mais unilaterais confirmados. Quando existirem grupos excluídos/ambíguos, mostrar também seus montantes por lado em bloco separado; somatórios desconhecidos têm marcador de incompletude. Evitar adicionar estágios de crédito entre si, principal com total ou o mesmo RAD visto em duas perspectivas.
7. Escrever resultados em staging, verificar invariantes e publicar em transação curta. Invariantes: todo fato elegível pertence a um grupo ou a uma exceção identificada; toda evidência referencia input do run; null não se converte em 0; soma dos buckets por lado reconcilia com o total elegível daquele lado. Repetição idêntica deve produzir mesmo hash de resultado ordenado.

## Contrato federal consumido

A fonte governante é o pacote [api-rfb](api-rfb/00-indice.md) (consulta de 06/12/2026). Em divergência com qualquer resumo local, vale o pacote. Esta seção guarda o mapa de normalização que o motor usa. A [SPEC 02D](../SPEC-02D-contrato-oficial.md) leva o parser ao formato oficial.

| Métrica interna | Caminho relativo ao registro oficial | Comparador SAP proposto |
| --- | --- | --- |
| DEBITO_APURADO | `apuracao[].debitos[].cbs.apurado` | Débito de CBS do documento de saída, após mapear origem e regra de sinal |
| DEBITO_SALDO | `...cbs.saldoDevedor` | Saldo em aberto no mesmo corte, se houver extrato interno correspondente |
| DEBITO_EXTINTO | `...cbs.extinto` | Extinção acumulada comparável; pagamentos podem explicar a composição |
| CREDITO_APURADO | `apuracao[].creditos[].cbs.apurado` | Crédito apurado na entrada, validado no relatório fiscal |
| CREDITO_A_APROPRIAR | `...cbs.apropriacao.aApropriar` | Parcela pendente na mesma data e regra |
| CREDITO_APROPRIADO | `...cbs.apropriacao.apropriado` | Parcela apropriada, desde que identificada no SAP |
| CREDITO_UTILIZADO | `...cbs.apropriacao.utilizacao.utilizado` | Utilização reconhecida no controle interno |
| CREDITO_SALDO | `...cbs.apropriacao.utilizacao.naoUtilizado.saldoCredor` | Saldo disponível no corte |
| PAGAMENTO_PRINCIPAL, PAGAMENTO_MULTA, PAGAMENTO_JUROS, PAGAMENTO_TOTAL | `apuracao[].pagamentos[].composicao[].principal`, `multa`, `juros`, `total` | Extrato financeiro como contribuinte ou adquirente, preservando o tipo RAD (1) ou PCONT (2) |
| RECOLHIMENTO_PRINCIPAL, RECOLHIMENTO_MULTA, RECOLHIMENTO_JUROS, RECOLHIMENTO_TOTAL | mesmo caminho no feed de recolhimentos | Extrato de recolhimento como adquirente, com `niFornecedor` |

Os demais valores opcionais mantêm métricas próprias, sem soma implícita. Débito: `DEBITO_EXCEDENTE`, `DEBITO_INEXIGIVEL`, `DEBITO_SUSPENSO`, `DEBITO_PGTO_ANTECIPADO`. Crédito: `CREDITO_EXCEDENTE`, `CREDITO_INAPROPRIAVEL`, `CREDITO_SUSPENSO`, `CREDITO_PRESCRITO`, `CREDITO_INUTILIZAVEL`, `CREDITO_RESTABELECIDO`, `CREDITO_PEDIDO_RESSARCIMENTO`. Os caminhos completos e as obrigatoriedades estão nos schemas ([débito](api-rfb/12-schema-debito.md), [crédito](api-rfb/13-schema-credito.md), [pagamento](api-rfb/14-schema-pagamento.md), [recolhimento](api-rfb/15-schema-recolhimento.md)).

| Campo oficial | Regra na ingestão |
| --- | --- |
| `apuracao[].pa` e `composicao[].pa` | `MM/AAAA` no arquivo; normalizar para `AAAA-MM` e preservar o original no bruto |
| `ni` | Raiz de 8 dígitos numéricos, texto; confere com o escopo do tíquete |
| `niConsumidor` | 11 ou 14 dígitos; nunca confundir com a raiz. Significado não definido no pacote (hipótese: titular da credencial ou procurador) |
| `origem`, `documento` | Inteiros; guardar o código original e o dicionário versionado |
| `chave` | Texto de 1 a 100 caracteres |
| `numeroDARF` | Texto de 17 dígitos |
| `vencimento` | Pagamentos: date-time no RAD e date no PCONT. Recolhimentos: date |
| Valores | Decimal no Python, NUMERIC no PostgreSQL, string decimal na API interna; omissão de opcional é diferente de zero e de `null` |
| `apuracao: []` | Ausência de alterações na janela; preservar fatos anteriores |
