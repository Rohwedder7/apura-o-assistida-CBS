# SPEC 05B · Completar a mesa fiscal e exportar evidências

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Mesa de trabalho com fila por responsável, filtros e exportação do run.

**Entrada.** [05A · Demonstrar o percurso do analista no navegador](SPEC-05A-tela-piloto.md) · [04B · Separar créditos por estágio](SPEC-04B-creditos.md) · [04C · Conciliar pagamentos e recolhimentos por composição](SPEC-04C-financeiro.md) · [04D · Tratar divergências e revisar o período](SPEC-04D-fechamento.md).

**Rastreabilidade.** RF-01, RF-08, RF-09, RF-10, RF-11, RF-13, RF-15, RF-16. Cenários associados: AT-01, AT-13, AT-16, AT-17, AT-20. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/web/src, apps/api/cbs, apps/persistence.

## Implementação

1. Ligar abas de crédito/financeiro aos respectivos contratos. Compor fila navegável segundo motivo, prazo e responsável, inspirada no tratamento de exceções da V360.
2. Criar dossiê com matriz, PA, corte, hashes, regras, filtros, cobertura, achados, linha de origem e aprovação.
3. Medir paginação no servidor, conferir teclado, zoom, foco e tabela equivalente ao gráfico. Neutralizar texto de fórmula na exportação.

## Contrato desta entrega

POST /api/v1/exportacoes fixa run, filtros e escopo. GET /api/v1/exportacoes/{id} verifica autorização na consulta e no download. Mostrar validade do arquivo e identificação do corte. Caso o processamento falhe, o run permanece disponível.

## Critérios de aceite

- [ ] Desde o indicador, localizar B, justificar, revisar e exportar. Contagem e somas do arquivo coincidem com os filtros e o run.
- [x] Chave longa é texto no XLSX, valor negativo mantém significado numérico e comentário não se torna fórmula. Registrar benchmark inicial.

## Andamento (para retomada)

- **05B-1 (2026-12-30).** Em `/execucoes`, a execução aberta é baixada em XLSX por `GET /api/v1/conciliacoes/{run_id}/exportacao`, só na demonstração, com as abas Resultados, Itens e Contexto. Entram só as justificativas aceitas para os mesmos valores. Linhas, situações e somas são conferidas com a execução antes de o arquivo sair, e a exportação é auditada. Neste arquivo, dinheiro é número com duas casas; acima de 15 dígitos, é texto. Os relatórios não mudaram. Com mais de 200 diferenças a exportação é recusada, porque a leitura dos aceites para nesse limite.
- **Critérios.** O segundo foi aceito pelo Fiscal em 2026-12-30, com base nos testes, no benchmark inicial e no percurso feito pela sessão. O primeiro está em parte: o arquivo é da execução inteira, sem filtros, e não há percurso desde o indicador.
- **Benchmark inicial (2026-12-30).** 10.000 grupos sintéticos (200 diferenças, 9.800 com cobertura pendente, sem justificativas), 10 exportações pelo nginx em Docker local, em Apple M4 com 10 CPUs e 8 GB para o Docker: mediana de 2,09 s, máximo de 2,24 s, arquivo de 1.058 KiB, pico de 175 MiB na API. O nginx corta em 15 s. Repetir com `harness/perf_dossie.py`.
- **Falta nesta SPEC.** `POST /api/v1/exportacoes` e `GET /api/v1/exportacoes/{id}`, com filtros e validade do arquivo; linha de origem de cada item (lote, aba, linha e ponteiro); fila por responsável; abas de crédito e financeiro; aceite registrado em resultado que não é diferença; exportação fora da demonstração.

## Passagem para a próxima etapa

Jornada operacional integral em ambiente sintético e dossiê verificável para qualificação.

**Próximas entregas que usam este resultado.** A [06A · Segregar matrizes, perfis e credenciais](SPEC-06A-acessos.md) deixou de depender desta entrega (passa a depender de 05E e 05J); a exportação do run, quando implementada, herda a política de acesso por empresa da 06A ([ADR 020](../decisions/020-acesso-por-empresa.md)).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
