# Regras comuns das solicitações assíncronas

**Revisão da fonte:** 1.2 · 11/12/2026. **Consulta:** 17/12/2026 (antes: 1.1, 06/12/2026). **Aplicação na harness:** 01B, 02A–02C e [02G](../../SPEC-02G-contratos-11-12.md).

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/guiaapiassincrona.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

O backend autentica a matriz via OAuth2 Client Credentials. Os quatro recursos de consulta e as duas gerações de DARF recebem POST e devolvem um tíquete (HTTP 201). Sem webhook, `urlRetorno` vai como `""` e o acompanhamento é pela situação; com webhook, a URL precisa ser HTTPS pública e a Receita testa a disponibilidade com HEAD. A notificação traz `tiqueteSolicitacao` e `situacao` no sucesso ou `codigoErro` e `mensagemErro` no erro. Concluída, o cliente pede o link (`urlAssinada`) e baixa o arquivo por GET direto, sem Bearer e sem cabeçalhos adicionais. Arquivo em JSON UTF-8.

Endereços (origem fixa `https://api.receitafederal.gov.br`): Produção `/apuracao-cbs/v2`, Produção Restrita `/prr-apuracao-cbs/v2`. Na aplicação o caminho vem da configuração por ambiente (ADR 018).

## Limites e retornos (seção 7, versão 1.2)

| Ação | Limite | Retorno após o limite |
| --- | --- | --- |
| Requisição (abertura) | 4 por dia, por credencial e por API; reinício à meia-noite (00:00); não se aplica à geração de DARF | 429 |
| Processamento | 240 minutos (4 horas) | Situação de erro |
| Download | 48 horas após a conclusão | 404 |

A fonte não informa o fuso da meia-noite; a aplicação usa `America/Sao_Paulo` como suposição (ADR 006 D2). O limite local da demonstração é 2; o modo real usa 4.

**Lacuna (02G).** O guia diz que o estouro de 240 min leva à "situação de erro"; a página de situação 1.4 exemplifica `EXPIRADA` com a mensagem de tempo excedido. O worker encerra por `DEADLINE_EXCEEDED` (`RFB_PROCESSAMENTO_EXCEDIDO`) sem um GET final.

## Sequência implementada (só polling)

1. O FastAPI cria uma intenção local com ambiente, credencial lógica, recurso e matriz. O serviço Prisma reserva a intenção em transação.
2. O worker obtém o token e envia `{"urlRetorno":""}`. Persiste o tíquete antes de liberar o trabalho. Timeout após envio deixa abertura incerta; nenhuma instância repete o POST automaticamente.
3. Consulta a situação com backoff. Após a conclusão, pede o link autenticado e baixa o objeto por um cliente separado.
4. Persiste bruto privado, hash, versão do schema, escopo e horário de promoção. A tela mostra separadamente situação federal e ingestão local.

## Evolução com webhook

Decisão do usuário (17/12/2026): só com HTTPS público. A FAQ informa que o callback não traz assinatura nem autenticação de origem. Confirmar a situação no endpoint autenticado e tornar a recepção idempotente. A faixa de origem de produção publicada é 189.9.61.23/32; torná-la configuração por ambiente e revisar a fonte antes de ativar. A URL assinada é segredo temporário (48 h): nunca em log, métrica ou navegador.

## Aceite para o Build

- Interromper o worker depois do 201 e retomar com o mesmo tíquete persistido. Se o tíquete não chegou a ser gravado, expor a abertura incerta.
- Simular duas notificações e verificar uma única promoção. Sem callback, completar o mesmo percurso por polling.

## Leituras necessárias

[Situação da solicitação](06-situacao.md) · [Obtenção do link e download do arquivo](07-download.md) · [FAQ operacional e cobertura dos dados](10-faq.md) · [Receita Integra · autenticação de produção](11-receita-integra.md)
