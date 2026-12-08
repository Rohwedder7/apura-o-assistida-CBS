# SPEC 02C · Reconstruir histórico e declarar cobertura

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Uma consulta local por matriz, PA e métrica informa cobertura e respectiva evidência.

**Entrada.** [02B · Baixar e validar os quatro arquivos oficiais](SPEC-02B-download-rfb.md).

**Rastreabilidade.** RF-05, RF-06, RF-12, RF-13. Cenários associados: AT-08, AT-14, AT-19. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/api/cbs, apps/persistence/prisma, contratos de sincronização.

## Implementação

1. Separar PA fiscal, janela de consulta, instante de conhecimento e data da versão oficial.
2. Versionar cada fato e registrar lacunas, inclusive arquivo que expirou antes da ingestão. Exigir baseline verificável para declarar completude.
3. Consumir arquivo vazio preservando fatos prévios; atualização tardia deve aparecer somente em cortes que já a conheciam.

## Contrato desta entrega

GET /api/v1/cobertura deve devolver por lado a situação COMPLETA, PARCIAL ou INDETERMINADA, a abrangência, o corte e os motivos. O cálculo combinado final usa também a declaração de filiais e universo da importação SAP de 03B.

**Revisão 06/12/2026 · contrato oficial.** Em débitos e créditos o arquivo oficial traz `atualizacao` por item, que serve de data da versão oficial. Em pagamentos e recolhimentos não há data por item: versionar por lote, `geradoEm` e hash, e criar conflito de versão em empate sem ordenação confiável ([FAQ](referencias/api-rfb/10-faq.md)). A abertura não aceita filtro por PA. Havendo consulta concluída nos últimos três meses, a janela parte da conclusão mais recente com recuo de até oito dias. Sem ela, começa no primeiro dia do mês corrente. A normalização do formato oficial é a [02D](SPEC-02D-contrato-oficial.md).

## Contrato da Receita (api-rfb)

Fonte: [FAQ, pergunta 13](referencias/api-rfb/10-faq.md).

- Havendo consulta concluída sem erro nos últimos três meses, o arquivo parte do histórico mais recente, **com recuo limitado a oito dias**. Sem ela, começa no primeiro dia do mês atual.
- Exemplo oficial: consulta em 29/09 às 10h, após conclusão em 10/09, traz alterações desde 22/09 à meia-noite. O intervalo anterior fica sem cobertura.
- `apuracao: []` significa que a janela não acrescentou fatos; os já conhecidos permanecem.
- Conclusão remota sem download pode deixar lacuna na consulta seguinte.
- Documento SAP ausente dentro de uma lacuna é pendência de cobertura, não divergência.

**Ainda não implementado:** o sistema registra lacuna por solicitação que falhou ou expirou, mas **não calcula a janela de cada arquivo nem detecta o intervalo descoberto** pelo recuo de oito dias. Como nenhum fluxo declara `COMPLETA`, isso não gera falsa completude.

## Critérios de aceite

- [x] Após arquivo vazio a contagem de fatos anteriores é preservada. *Evidência de software: `coverage.db.test.mjs` (PostgreSQL real) e `test_coverage.py`; não é aceite fiscal.*
- [x] Um débito atualizado em PA anterior tem versões visíveis nos respectivos cortes. Primeiro arquivo sem baseline mantém cobertura indeterminada. *Evidência de software: `test_coverage.py`, `test_cobertura_api.py`, `test_sync_worker.py` e `coverage.db.test.mjs`; decisões no [ADR 008](../decisions/008-cobertura-fatos.md). A política de baseline aguarda validação fiscal; nenhum fluxo declara COMPLETA.*
- [ ] Intervalo entre conclusões maior que o recuo de oito dias é registrado como lacuna, com início e fim.
- [ ] A primeira consulta, ou a sem conclusão nos últimos três meses, declara a janela a partir do primeiro dia do mês atual.

## Passagem para a próxima etapa

Visão temporal dos fatos, política de lacunas e evidência de cobertura para o motor e o fechamento.

**Próximas entregas que usam este resultado.** [04A · Conciliar débito de saída até o documento](SPEC-04A-motor-debitos.md).

**Consultar ao implementar.** [Contrato federal, schemas e cobertura](referencias/api-rfb/00-indice.md) · [Testes e gates](referencias/aceite-e-operacao.md)
