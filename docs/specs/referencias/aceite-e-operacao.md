# Testes e operação

[Índice](../SPEC.md)

## 8. Matriz mínima de testes de aceitação

Cada linha exige fixture de entrada versionada, ação observável e asserção sobre a saída. Preferir validação na API para semântica e UI para navegação. Rodar testes de persistência e concorrência contra PostgreSQL com migrations reais. Fixtures não devem conter documentos fiscais, credenciais ou identidades reais.

| Teste | RF | Preparação e ação | Resultado a demonstrar |
| --- | --- | --- | --- |
| AT-01 Contexto | RF-01 | Trocar matriz e PA com detalhe aberto | Detalhe fecha ou recarrega no novo contexto; filtros, totais e exportação refletem o mesmo escopo |
| AT-02 Equivalência | RF-02, RF-03 | Mesmas linhas em CSV pt-BR e XLSX; chave textual com zeros e valor 1.234,56 | Valor canônico 1234.56 e chave integral; localidade e versão identificáveis |
| AT-03 Rejeição | RF-02, RF-04 | Linha com chave numérica imprecisa, fórmula, coluna ambígua ou arquivo acima do limite | Lote não promovido; relatório indica localização e causa sem expor o arquivo inteiro |
| AT-04 Idempotência SAP | RF-04, RF-12 | Reenviar o mesmo lote, confirmar em paralelo, depois corrigir um item | Uma promoção lógica na primeira versão; correção gera novo manifesto sem apagar a primeira |
| AT-05 Ciclo oficial | RF-05 | POST com ETA −1, situação pendente, processando, concluída, link, objeto | Tíquete persistido, espera limitada, download isolado e publicação verificada |
| AT-06 Recuperação | RF-05, RF-06 | Queda após conclusão oficial, arquivo truncado e reinício antes da expiração | Recuperação pelo mesmo tíquete, SHA válido e uma promoção; se expirou, lacuna explícita |
| AT-07 Cota | RF-05 | Duas instâncias disputam a última abertura simulada; POST anterior com desfecho incerto | Reserva atômica, nenhuma repetição cega, estado acionável e contadores por recurso |
| AT-08 Cobertura | RF-06, RF-13 | Primeiro arquivo sem baseline; sequência posterior vazia e PA histórico alterado | Vazio não apaga dados; lacuna mantém fechamento completo bloqueado |
| AT-09 Débitos | RF-07, RF-10 | Caso A–E com regra N:1 de itens distintos, cobertura confirmada e tolerância zero | Cinco grupos, três pares e ponte −14,90 conforme PRD; composição acessível |
| AT-10 Identidade | RF-07, RF-10 | Mesmo item repetido, chave em PA diferente, zero conhecido e lado ausente | Ambiguidade ou pista de PA com evidência; ausência não vira zero |
| AT-11 Crédito | RF-08 | Caso 100/60/20/40 da fase 04B com e sem coluna de apropriação | Somente métricas equivalentes concorrem; o delta de −2,00 pertence apenas à apropriação |
| AT-12 Financeiro | RF-09 | RAD em duas perspectivas; PCONT com duas composições | Mantém perspectivas e componentes; nenhuma duplicação de total nem vínculo documental inventado |
| AT-13 Tratativa | RF-11, RF-13 | Operador propõe justificativa e revisor aceita; duas edições concorrentes | Motivo e evidência persistidos, conflito sinalizado e valor calculado intacto |
| AT-14 Reprocessamento | RF-12, RF-13 | Executar novamente mesmo manifesto; publicar atualização tardia em novo corte | Hash determinístico na repetição; novo run e diff por chave no corte posterior |
| AT-15 Autorização | RF-14, RF-16 | Dois usuários de matrizes diferentes e um auditor somente leitura | API recusa leitura cruzada mesmo com ID válido, inclusive exportação e job; auditor não altera tratativa |
| AT-16 Performance | RF-15 | 100 mil linhas por fonte; registrar máquina e aquecimento; repetir paginação | Reportar tempo do run, P95, memória, volumes e comparação com metas do PRD |
| AT-17 Exportação | RF-10, RF-16 | Filtrar e exportar linhas com chave longa, comentário textual especial e valor negativo | Contagem e totais coincidem com filtros; chaves e valores conservados, comentário exportado como texto |
| AT-18 Emissão | RF-17 | Percorrer todas as ações do MVP com espião sobre o transporte RAD/PCONT | Zero chamadas de geração, mesmo quando o run é reprocessado |
| AT-19 Versão de schema | RF-05, RF-06 | Arquivo com campo extra opcional e segundo arquivo com campo obrigatório ausente | Aplicar política versionada aos extras, reter bruto; erro incompatível isola o lote sem promover dados inválidos |
| AT-20 Navegação | RF-01, RF-10, RF-11 | Do card de divergência abrir B, examinar linha SAP, registrar causa e retornar | Mesmo filtro e página, foco restaurado; badge, tabela e dossiê concordam |
| AT-21 Ajustes e arredondamento | RF-03, RF-07, RF-08 | Entrada com sinal invertido, escala excedente ou origem especial sem regra | Revisão explícita e valor bruto preservado; sinal/escala só mudam sob regra de layout testada |

## 9. Gates, operação e passagem entre agentes

### 9.1 Gate de integração local

Na raiz do starter, após preparar versões do README, usar os comandos reais da harness. O primeiro bloco valida qualidade e segurança. Os testes AT são trabalho incremental a incorporar aos gates conforme a fase. Auditoria de dependências exige acesso aos respectivos serviços.

```bash
npm ci
python harness/verify.py
python harness/gate.py qualidade
python harness/gate.py seguranca
```

A seguir, validar o fluxo no Compose. Se o serviço ainda estiver inicializando, consultar os logs locais antes de classificar o teste. Ao encerrar a demonstração, preservar os volumes com docker compose down.

```bash
docker compose up --build -d
docker compose ps
curl -fsS http://127.0.0.1:8080/api/ready
```

**Evidência mínima do PR.** Identificar fase, BN/RF, teste AT, dados sintéticos e resultado observado. Para migration, mostrar aplicação sobre base existente e estratégia de recuperação. Para alteração de cálculo, anexar antes/depois de pelo menos um par e da ponte de totais. Para integração externa, anexar apenas metadados saneados e marcar se a verificação foi simulada ou autorizada em ambiente real. Falha de infraestrutura que impede teste fica registrada como não verificado.

### 9.2 Segurança e recuperação operacional

| Situação | Ação prevista | Como comprovar |
| --- | --- | --- |
| Upload e armazenamento | Validar extensão e conteúdo, quantidade de entradas, bytes descompactados e tempo de parsing. Impedir escape de diretório. Usar ID interno independente do nome do arquivo, volume privado e leitura sem execução de macros. | Arquivos sintéticos limítrofes são recusados; nenhum objeto se torna público |
| Download temporário | Exigir HTTPS, validar host/destino segundo lista aprovada do ambiente RFB, controlar redirecionamentos, timeouts, tamanho e resolução para rede privada; não registrar query string. | Simulador apresenta destino inválido, resposta grande e URL expirada; o job não promove conteúdo |
| Segredos e evidência | Mascarar token, URL assinada e identificadores fiscais em erros e métricas. Acesso ao bruto exige autorização do escopo, com registro de leitura/exportação conforme política corporativa. | Amostra de logs e rastros da operação não contém credencial nem conteúdo fiscal |
| Publicação interrompida | Reivindicar job abandonado após lease, validar hash e checkpoints, completar staging ou isolá-lo. Expor último resultado consistente com seu corte. | Simulação de interrupção antes/depois do commit converge para uma única publicação |
| Dados incorretos | Suspender promoção do recurso ou layout, isolar lote e registrar motivo. Reprocessar nova versão do normalizador a partir do bruto preservado. | Comparação anterior/nova explica alterações e mantém a trilha antiga |
| Falha de migration | Fazer backup antes de mudança incompatível; priorizar alterações aditivas, verificar versão de leitores e só remover campo após migração dos consumidores. | Restaurar em cópia isolada e demonstrar leitura dos totais e evidências do run |
| Retenção e expurgo | Fiscal, TI e área responsável definem prazo por bruto, fato, exportação e log. Antes do expurgo, verificar retenções excepcionais e impacto na reproduzibilidade. | Registro do descarte identifica categoria, período, aprovador e evidência que continuará acessível |

**Triagem de diferença.** Conferir primeiro ambiente/matriz, PA, métrica e corte. Em seguida conferir versão e cobertura de cada fonte, identidade do documento, regra de agregação e sinal. Se o cálculo estiver correto mas a causa for desconhecida, abrir tratativa fiscal. Se houver inconsistência técnica, preservar manifesto, hash e IDs internos, isolar a execução e comparar a correção em novo run.

**Operação diária do piloto.** O operador verifica falhas de coleta e expiração por recurso antes de iniciar novo confronto. Ao concluir, confronta totais com o extrato de controle, documenta abrangência e encaminha exceções ao revisor. O revisor verifica uma amostra de pares e todos os bloqueadores definidos pela política, inspeciona a ponte de valores e assina internamente o escopo exato que revisou.

## Conformidade com o contrato oficial da Receita

Complementa os cenários AT-05 a AT-08 e AT-19 para o formato publicado em [api-rfb](api-rfb/00-indice.md). Exige a [SPEC 02D](../SPEC-02D-contrato-oficial.md).

| Verificação | Resultado esperado |
| --- | --- |
| Quatro exemplos oficiais de arquivo (débito, crédito, pagamento, recolhimento) contra os schemas Draft 2020-12, com `format` ligado e números lidos como Decimal | Débito, crédito e recolhimento passam. Pagamento **falha** como publicado (vencimento RAD só com data, e o schema exige date-time): divergência registrada no [ADR 013](../../decisions/013-contrato-oficial-rfb.md) |
| Exemplos de erro de DARF RAD e PCONT contra os respectivos schemas | Ambos passam |
| Exemplos de sucesso de DARF RAD e PCONT como publicados | Ambos falham: o exemplo usa `dataMaximaPagamento` e o schema exige `dataVencimento`. É divergência conhecida e fica registrada, sem classificar sucesso automaticamente |
| Remover campo obrigatório com valor zero (`saldoDevedor`, `naoUtilizado`) | Falha de schema |
| Código de origem ou de modelo fora da enumeração | Falha de contrato e o bruto é guardado |
| Variantes de pagamento: PCONT com `chaveDFE`, RAD sem `niAdquirente`, formato de vencimento trocado | Todas falham |
| Recolhimento com `vencimento` com hora, tipo 2 ou composição sem `niFornecedor` | Todas falham; composição sem `chaveDFE` é aceita |
| Orçamento de token: dois jobs simultâneos, expiração e terceira solicitação na mesma hora | Um token reutilizado, uma renovação, terceira recusada localmente |
| Divergência entre o schema local e o hash oficial fixado | Teste offline falha |
| Logs e rastros da autenticação e do download | Sem `client_secret`, `access_token` nem a query da URL assinada |

Os testes usam exemplos sanitizados e transporte simulado. Nenhum contata a Receita. A confirmação no ambiente autorizado fica na [SPEC 06B](../SPEC-06B-homologacao.md).
