# Situação da solicitação

**Revisão da fonte:** 1.2 · 14/10/2026. **Consulta:** 06/12/2026. **Aplicação na harness:** 02A.

[Documento oficial](https://docs.receitafederal.gov.br/apuracao-cbs/situacao-solicitacao.html) · [Índice do pacote](00-indice.md)

## Contrato da Receita

`GET https://api.receitafederal.gov.br/apuracao-cbs/v2/situacao/{tiqueteSolicitacao}`. Enviar Bearer e identificar o tíquete da abertura. O campo de negócio é `situacao`. A página mostra expiração inclusive em HTTP 200 e exemplos de erro em 400/401/404/500.

## Tabela de decisão do worker

| Situação | Ação local |
| --- | --- |
| PENDENTE | Persistir observação e reagendar. |
| EM_PROCESSAMENTO | Manter mesma solicitação e ajustar próxima verificação. |
| CONCLUIDA | Enfileirar a obtenção do link uma vez. |
| ERRO | Guardar codigoErro e mensagemErro saneados, encerrar ou encaminhar para análise conforme causa. |
| EXPIRADA | Registrar a expiração e a lacuna potencial. Verificar o histórico antes de autorizar outra abertura. |

## Recuperação e exposição ao operador

Persistir separadamente HTTP, estado federal e estado da ingestão. Um erro de transporte na leitura não prova falha no processamento remoto. Se a sessão expirar, coordenar atualização de token dentro da cota e tentar novamente o GET. Com webhook e polling simultâneos, a transição para download deve ser compare-and-set. A tela pode consultar a projeção no PostgreSQL mesmo quando a RFB estiver indisponível.

## Aceite para o Build

- Dado HTTP 200 com EXPIRADA, não tentar baixar objeto.
- Ao receber CONCLUIDA duas vezes, criar apenas um trabalho de download.
- Um status desconhecido mantém evidência e aciona revisão de contrato, sem promover o arquivo.

## Leituras necessárias

[Regras comuns das solicitações assíncronas](01-fluxo-assincrono.md) · [Obtenção do link e download do arquivo](07-download.md) · [FAQ operacional e cobertura dos dados](10-faq.md)
