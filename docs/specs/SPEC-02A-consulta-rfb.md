# SPEC 02A · Abrir consultas e acompanhar o tíquete

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Adaptador oficial de abertura e situação com transporte simulado.

**Entrada.** [01B · Executar jobs recuperáveis](SPEC-01B-jobs.md).

**Rastreabilidade.** RF-05. Cenários associados: AT-05, AT-07. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** contracts/rfb-endpoints.json, apps/api/cbs, apps/persistence.

## Implementação

1. Configurar OAuth no backend e separar credencial, ambiente, matriz e feed. Criar simulador determinístico de resposta.
2. Reservar cota por credencial e recurso, abrir consulta e persistir o tíquete. Modelar ETA desconhecida e polling com backoff.
3. Em desfecho incerto do POST, guardar a intenção para investigação. O refresh da UI consulta o job local.

## Contrato desta entrega

Entrada do produto: POST /api/v1/sincronizacoes. Saída: 202 e jobId. A rota GET /api/v1/sincronizacoes/{id} consulta o estado local. O POST da Receita recebe raiz e recurso; a estimativa de processamento não determina o período de apuração.

**Revisão 06/12/2026 · contrato oficial.** A autenticação oficial usa `POST https://api.receitafederal.gov.br/token` (client credentials, token de 1 hora, limite de 2 tokens por hora), conforme a [Receita Integra](referencias/api-rfb/11-receita-integra.md). O orçamento de tokens é separado do limite de 4 aberturas por dia, por credencial e por feed. Esta entrega usa o provedor simulado. O provedor real e o mapa de erros HTTP ficam na [02D](SPEC-02D-contrato-oficial.md).

## Contrato da Receita (api-rfb)

Fontes: [fluxo assíncrono](referencias/api-rfb/01-fluxo-assincrono.md), [situação](referencias/api-rfb/06-situacao.md), [FAQ](referencias/api-rfb/10-faq.md), [Receita Integra](referencias/api-rfb/11-receita-integra.md) e as páginas [02](referencias/api-rfb/02-debitos.md) a [05](referencias/api-rfb/05-recolhimentos.md). Base: `https://api.receitafederal.gov.br/apuracao-cbs/v2`.

| Operação | Requisição | Resposta |
| --- | --- | --- |
| Abertura | `POST /debitos/{cnpj}`, `/creditos/{cnpj}`, `/pagamentos/{cnpj}` ou `/recolhimentos/{cnpj}`, com Bearer. `cnpj` é a raiz de 8 dígitos, em texto. Corpo `{"urlRetorno":""}` para polling | 201 com `tiqueteSolicitacao` e `tEASegundos` (−1 = estimativa indisponível). 400, 401 e 500 com `codigoErro` e `mensagemErro` |
| Situação | `GET /situacao/{tiqueteSolicitacao}`, com Bearer | Campo `situacao`: `PENDENTE`, `EM_PROCESSAMENTO`, `CONCLUIDA`, `ERRO`, `EXPIRADA`. A expiração pode vir em HTTP 200. Erros 400, 401, 404 e 500 |

- Processamento: limite de 240 minutos.
- Cota: até **4 aberturas por dia, por API e por credencial, para cada um dos quatro feeds**, com reinício à meia-noite. O fuso não é informado. A abertura não aceita filtro por PA.
- Receita Integra: 403 é autorização insuficiente e 429 é limitação.
- Situação desconhecida preserva a evidência e não promove arquivo. Erro de transporte na leitura não prova falha no processamento remoto.
- Callback (`urlRetorno` preenchida), **fora do MVP**: exige HTTPS público durante a espera, a Receita testa com `HEAD` e depois envia `POST` com situação e tíquete (sucesso) ou código e mensagem (erro). Não há assinatura, mTLS nem cabeçalho de autenticação. A origem de produção publicada é `189.9.61.23/32`. Todo aviso precisa ser revalidado pelo GET de situação e recebido de forma idempotente.

**Decisão local que difere do oficial.** `CBS_QUOTA_DAILY_LIMIT` é 2 por padrão, abaixo do limite de 4. É uma reserva nossa, não regra da Receita.

## Critérios de aceite

- [ ] Com uma abertura restante e dois workers há no máximo uma abertura aceita.
- [ ] ETA −1 não causa loop ativo. Após timeout de abertura, reiniciar o processo não dispara outro POST automaticamente.
- [ ] O limite local de aberturas é uma configuração documentada, nunca acima das 4 oficiais por credencial e feed.

## Passagem para a próxima etapa

Job consultável com tíquete, recurso, situação terminal e instante da próxima ação.

**Próximas entregas que usam este resultado.** [02B · Baixar e validar os quatro arquivos oficiais](SPEC-02B-download-rfb.md).

**Consultar ao implementar.** [Contrato federal, schemas e cobertura](referencias/api-rfb/00-indice.md) · [Testes e gates](referencias/aceite-e-operacao.md)
