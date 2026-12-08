# Regras comuns das solicitações assíncronas

**Revisão da fonte:** 1.1 · 14/10/2026. **Consulta:** 06/12/2026. **Aplicação na harness:** 01B e 02A–02C.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/guiaapiassincrona.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

O backend autentica a matriz via OAuth2 Client Credentials. Os quatro recursos recebem POST e devolvem um tíquete. O limite de processamento é de 240 minutos. Quem informa callback precisa manter HTTPS público durante a espera: a Receita testa a disponibilidade com HEAD. O POST posterior informa situação e tíquete no sucesso ou código e mensagem no erro. O guia recomenda contingência por polling. O arquivo fica disponível por até 48 horas após o aviso de pronto.

## Sequência proposta para o MVP Docker

1. O FastAPI cria uma intenção local com ambiente, credencial lógica, recurso e matriz. O serviço Prisma reserva a intenção em transação.
2. O worker obtém o token e envia `{"urlRetorno":""}`. Persiste o tíquete antes de liberar o trabalho. Um timeout após envio deixa abertura incerta; outra instância não abre novo POST automaticamente.
3. Consultar situação com backoff. Após conclusão, pedir o link autenticado e baixar o objeto por um cliente separado.
4. Persistir bruto privado, hash, versão do schema, escopo e horário de promoção. A tela mostra separadamente situação federal e ingestão local. Só habilitar a conciliação para lotes promovidos.

## Evolução com webhook

A FAQ informa que o callback não traz assinatura nem autenticação adicional de origem. Confirmar situação no endpoint autenticado e tornar a recepção idempotente. Tratar erro sem tíquete como sinal de investigação, mantendo a verificação dos jobs pendentes. A faixa de origem de produção publicada nesta revisão é 189.9.61.23/32. Torná-la configuração por ambiente e revisar a fonte antes da ativação. Alguns exemplos dos recursos mencionam HTTP para callback; o guia comum prescreve HTTPS.

## Aceite para o Build

- Interromper worker depois do 201 e demonstrar retomada com o mesmo tíquete persistido. Se o tíquete não chegou a ser gravado, expor a abertura incerta.
- Simular duas notificações e verificar uma única promoção. Em Docker sem callback, completar o mesmo percurso por polling.

## Leituras necessárias

[Situação da solicitação](06-situacao.md) · [Obtenção do link e download do arquivo](07-download.md) · [FAQ operacional e cobertura dos dados](10-faq.md) · [Receita Integra · autenticação de produção](11-receita-integra.md)
