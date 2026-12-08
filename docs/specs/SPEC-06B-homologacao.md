# SPEC 06B · Homologar, restaurar e liberar a operação

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Decisão de liberação fiscal e técnica documentada para o escopo efetivamente testado.

**Entrada.** [06A · Segregar matrizes, perfis e credenciais](SPEC-06A-acessos.md).

**Rastreabilidade.** RF-05, RF-06, RF-13, RF-14, RF-15, RF-16. Cenários associados: AT-06, AT-08, AT-14, AT-15, AT-16, AT-17, AT-18. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** harness/gate.py, compose.yaml, docs/memory/STATE.md.

## Implementação

1. Homologar o layout com extratos SAP sanitizados, totais de controle e acesso Receita autorizado. Distinguir validação simulada e observada no ambiente.
2. Executar a jornada com perfis reais de teste, medir 100 mil linhas por fonte e P95 da primeira página nas condições do PRD.
3. Testar restauração isolada e recomputar hash e totais; acordar retenção, responsáveis por incidentes e objetivos de recuperação.

## Contrato desta entrega

Registrar no relatório a máquina, volumes por fonte, tempo do cálculo, P95 da página de 50 itens e duração da espera externa. Metas propostas do PRD: até 10 minutos no cálculo e 2 segundos no P95 da consulta aquecida. Utilizar tempos medidos e explicar desvios.

**Itens oficiais a homologar com credencial autorizada.** Confirmar o formato da requisição de token, os escopos concedidos e os ambientes ([Receita Integra](referencias/api-rfb/11-receita-integra.md)). Confirmar o fuso e o horário do reinício da cota diária de 4 aberturas por feed ([FAQ](referencias/api-rfb/10-faq.md)). Confirmar se `ni` e `niConsumidor` chegam como documentado, com timestamps com e sem offset. Confirmar os schemas de retorno e a política de baseline. Registrar cada item como observado no ambiente ou ainda simulado.

## Contrato da Receita (api-rfb)

Confirmar com credencial autorizada, além dos itens acima:

- a documentação publica apenas o servidor de **produção** ([Receita Integra](referencias/api-rfb/11-receita-integra.md));
- host de armazenamento da URL assinada, tamanho real dos arquivos e janela de 48 horas ([download](referencias/api-rfb/07-download.md));
- `vencimento` RAD em pagamentos: o exemplo traz date e o schema exige date-time ([schema](referencias/api-rfb/14-schema-pagamento.md));
- significado de `niConsumidor` e alcance de uma credencial de representante;
- se houver callback: HTTPS público, `HEAD` e a origem publicada ([fluxo](referencias/api-rfb/01-fluxo-assincrono.md)).

O [teste de conexão](../CONEXAO-RFB.md) cobre só a obtenção do token.

## Critérios de aceite

- [ ] Fiscal escolhe um documento e reconstitui o cálculo até suas duas fontes. TI restaura um run antigo com mesmos inputs e hash.
- [ ] Evidência registra limiares, medidas reais e decisão por escopo. Sem credencial ou layout homologado, manter como piloto sintético e registrar pendência.

## Passagem para a próxima etapa

Termo de aceite do escopo de consulta e conciliação, operação diária e dependências externas identificadas.

**Próximas entregas que usam este resultado.** [07 · Avaliar emissão futura de DARF](SPEC-07-darf-opcional.md).

**Consultar ao implementar.** [Matriz de testes e gates](referencias/aceite-e-operacao.md)
