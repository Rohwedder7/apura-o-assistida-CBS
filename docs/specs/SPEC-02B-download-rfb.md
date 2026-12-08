# SPEC 02B · Baixar e validar os quatro arquivos oficiais

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Um bruto validado e um lote promovido para cada feed simulado.

**Entrada.** [02A · Abrir consultas e acompanhar o tíquete](SPEC-02A-consulta-rfb.md).

**Rastreabilidade.** RF-05, RF-06. Cenários associados: AT-05, AT-06, AT-19. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/api/cbs, fixtures/, contracts/.

## Implementação

1. Na conclusão, obter o link com Bearer. Usar cliente separado sem Bearer para o objeto e controlar destino, tamanho e expiração.
2. Validar débito, crédito, pagamento e recolhimento contra a revisão de schema fixada. Conferir tíquete e matriz, distinguir procurador.
3. Guardar hash e ponteiro do bruto. Erro de schema ou interrupção deixa o lote isolado e recuperável.

## Contrato desta entrega

Entrada: tíquete concluído e credencial do contexto. A resposta autenticada de /download/{tiqueteSolicitacao} fornece a URL assinada. O worker entrega ao parser bytes íntegros e o identificador do lote; redigir erros sem expor query string.

**Histórico.** Os critérios marcados abaixo foram atendidos com o formato sintético `sint-2`. Desde a [02D](SPEC-02D-contrato-oficial.md) o parser segue os quatro schemas oficiais e arquivos `sint-2` novos são recusados.

## Contrato da Receita (api-rfb)

Fonte: [obtenção do link e download](referencias/api-rfb/07-download.md) e [FAQ](referencias/api-rfb/10-faq.md).

1. `GET /download/{tiqueteSolicitacao}` com Bearer e `Accept: application/json`. Em 200, `urlAssinada` e, se presente, `urlAssinadaExpiraEm`.
2. GET direto na URL temporária, **sem Bearer e sem cabeçalhos do cliente RFB**. O objeto é JSON UTF-8.

| Resposta do link | Conduta |
| --- | --- |
| 401 `NAO_AUTORIZADO` | Verificar token, consumidor e vínculo do tíquete; renovar só com fundamento |
| 404 `ARQUIVO_INDISPONIVEL` | Pode ser antes da conclusão ou tíquete inexistente: reconsultar a situação |
| 500 `ERRO_INTERNO` | Reagendar com limite, no mesmo tíquete |

O arquivo fica disponível por até **48 horas** após o aviso de pronto. Antes de confirmar o lote, conferir schema, tíquete e `ni`. A query da URL assinada não entra em log. Sem `urlAssinadaExpiraEm`, vale a janela oficial.

**Limites locais, não publicados pela Receita:** 5 MiB por arquivo (configurável) e 20.000 fatos por lote.

## Critérios de aceite

- [x] Quatro retornos representativos são promovidos uma vez. *Evidência de software: `test_rfb_feeds.py` valida os quatro schemas e `test_sync_worker.py` exerce download → parse → promoção; não é aceite fiscal.*
- [x] JSON truncado e matriz incompatível são recusados. O retry reaproveita o tíquete e o teste confirma que o servidor do objeto não recebeu token. *Evidência de software: `test_rfb_download.py`, `test_rfb_feeds.py`, `download.db.test.mjs`; Receita real continua fora de escopo.*

## Passagem para a próxima etapa

Lotes íntegros com hash, revisão do schema e coordenadas do registro.

**Próximas entregas que usam este resultado.** [02C · Reconstruir histórico e declarar cobertura](SPEC-02C-cobertura.md).

**Consultar ao implementar.** [Contrato federal, schemas e cobertura](referencias/api-rfb/00-indice.md) · [Testes e gates](referencias/aceite-e-operacao.md)
