# FAQ operacional e cobertura dos dados

**Revisão da fonte:** FAQ sem histórico de versão exibido. **Consulta:** 17/12/2026 (sem mudança de conteúdo relevante desde 06/12/2026). **Aplicação na harness:** 02A–02C, 04A, 06B e [02G](../../SPEC-02G-contratos-11-12.md).

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/faq.html) · [Índice do pacote](00-indice.md)

## Como interpretar as 14 perguntas

| Perguntas | Consequência para o sistema |
| --- | --- |
| 1–2 | Abrir com autenticação e usar callback HTTPS ou urlRetorno vazio e polling. |
| 3–5 | Callback não possui assinatura, mTLS nem cabeçalho autenticador específico. O sucesso informa tíquete/situação e a falha informa código/mensagem em JSON UTF-8. Revalidar antes de avançar. |
| 6–9 | Solicitar link após conclusão. A URL é temporária e dá acesso ao objeto específico. Baixar por GET isolado, respeitando a expiração e a janela de até 48 h após o aviso. |
| 10–11 | Modelar timestamps ISO 8601 e o limite de processamento de 240 minutos (a FAQ fala em "status de erro"; a página de situação 1.4 exemplifica `EXPIRADA`; ver [02G](../../SPEC-02G-contratos-11-12.md)). |
| 12 | Até quatro aberturas por dia, por API e por credencial para cada um dos quatro feeds; reinício à meia-noite (00:00). O guia comum 1.2 confirma e exclui a geração de DARF da cota. Nenhuma fonte identifica o fuso: a aplicação supõe `America/Sao_Paulo`. |
| 13 | Havendo consulta concluída sem erro nos últimos três meses, usar o histórico mais recente com recuo limitado a oito dias. Sem consulta concluída nesse período, o início é o primeiro dia do mês atual. |
| 14 | Usar HTTPS, restringir origem do callback e evitar exposição da URL assinada e do token. |

## Exemplo de cobertura e confronto

No exemplo oficial, consulta em 29/09 às 10h após uma conclusão em 10/09 retorna alterações desde 22/09 à meia-noite. O recorte usa dias de calendário nesse exemplo. Uma nota SAP de 15/09 ausente nesse arquivo continua com cobertura pendente até demonstrar histórico suficiente. Um lote vazio após coleta anterior válida indica que aquela janela não acrescentou fatos. Preservar os dados já conhecidos.

## Decisão de arquitetura

Persistir diário por credencial lógica, recurso e matriz, com evidência de baseline, lacuna conhecida, última conclusão remota e última promoção local. Usar quota compartilhada por credencial/recurso, incluindo execuções concorrentes e alertas para outros consumidores da mesma credencial. Abertura não recebe filtro livre por PA. O filtro do usuário atua sobre o acervo local versionado.

## Aceite para o Build

- Cobrir primeira consulta no mês e hiato superior a oito dias com consulta prévia recente.
- Simular conclusão remota sem download e provar que uma nova consulta pode deixar lacuna.
- Fazer dois workers disputarem a última abertura sem exceder o limite local da credencial.

## Leituras necessárias

[Regras comuns das solicitações assíncronas](01-fluxo-assincrono.md) · [Situação da solicitação](06-situacao.md) · [Obtenção do link e download do arquivo](07-download.md)
