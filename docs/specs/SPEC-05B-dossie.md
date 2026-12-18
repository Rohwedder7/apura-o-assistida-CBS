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
- [ ] Chave longa é texto no XLSX, valor negativo mantém significado numérico e comentário não se torna fórmula. Registrar benchmark inicial.

## Passagem para a próxima etapa

Jornada operacional integral em ambiente sintético e dossiê verificável para qualificação.

**Próximas entregas que usam este resultado.** A [06A · Segregar matrizes, perfis e credenciais](SPEC-06A-acessos.md) deixou de depender desta entrega (passa a depender de 05E e 05J); a exportação do run, quando implementada, herda a política de acesso por empresa da 06A ([ADR 020](../decisions/020-acesso-por-empresa.md)).

**Consultar ao implementar.** [Contratos da aplicação, dados e motor](referencias/contratos-do-projeto.md) · [Testes e gates](referencias/aceite-e-operacao.md)
