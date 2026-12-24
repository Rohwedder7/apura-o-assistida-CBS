# Especificações da Apuração Assistida CBS

Ponto de entrada das especificações. A ordem de implementação, as dependências e os marcos estão no [índice SPEC](SPEC.md). Cada entrega `SPEC-NN[letra]-*.md` pertence a uma das oito fases 00–07 e traz a seção `## Critérios de aceite`. O preflight (`python3 harness/verify.py`) reprova fase ausente, nome fora do padrão, SPEC sem critérios e este índice sem link para uma SPEC ou referência.

## Documentos-base

| Documento | Conteúdo |
| --- | --- |
| [SPEC](SPEC.md) | Índice de desenvolvimento, ordem, dependências, marcos e uso dos agentes |
| [PRD](PRD.md) | Requisitos do produto (RF), experiência, layout da planilha e caso fiscal A–E |
| [BND](BND.md) | Necessidades de negócio, objetivos e níveis de evolução |

## Fases e entregas

| Fase | Entregas |
| --- | --- |
| 00 · Baseline | [00 · Reproduzir o starter e fixar a referência fiscal](SPEC-00-baseline.md) |
| 01 · Persistência e jobs | [01A · Versionar fontes e definir o escopo de dados](SPEC-01A-persistencia.md) · [01B · Executar jobs recuperáveis](SPEC-01B-jobs.md) |
| 02 · Receita | [02A · Abrir consultas e acompanhar o tíquete](SPEC-02A-consulta-rfb.md) · [02B · Baixar e validar os quatro arquivos oficiais](SPEC-02B-download-rfb.md) · [02C · Reconstruir histórico e declarar cobertura](SPEC-02C-cobertura.md) · [02D · Adotar o formato oficial dos arquivos e a autenticação real](SPEC-02D-contrato-oficial.md) · [02E · Ler sincronizações, lotes e fatos da Receita já gravados](SPEC-02E-leitura-rfb.md) · [02F · Eleger a versão vigente dos fatos da Receita pela data de atualização](SPEC-02F-vigencia.md) · [02G · Alinhar a integração aos contratos oficiais de 11/12/2026](SPEC-02G-contratos-11-12.md) · [02H · Guardar o histórico tipado dos arquivos da Receita](SPEC-02H-historico-tipado.md) |
| 03 · SAP | [03A · Ler, mapear e pré-validar CSV e Excel](SPEC-03A-leitura-sap.md) · [03B · Confirmar, corrigir e substituir lote SAP](SPEC-03B-promocao-sap.md) · [03C · Importar as notas do SAP com arquivo modelo](SPEC-03C-importacao-sap-modelo.md) |
| 04 · Motor e conciliação | [04A · Conciliar débito de saída até o documento](SPEC-04A-motor-debitos.md) · [04B · Separar créditos por estágio](SPEC-04B-creditos.md) · [04C · Conciliar pagamentos e recolhimentos por composição](SPEC-04C-financeiro.md) · [04D · Tratar divergências e revisar o período](SPEC-04D-fechamento.md) · [04E · Motor de indicadores fiscais sobre o histórico tipado](SPEC-04E-motor-indicadores.md) |
| 05 · Interface | [05A · Demonstrar o percurso do analista no navegador](SPEC-05A-tela-piloto.md) · [05B · Completar a mesa fiscal e exportar evidências](SPEC-05B-dossie.md) · [05C · Organizar a navegação e o contexto fiscal da aplicação](SPEC-05C-shell-e-navegacao.md) · [05D · Apresentar conciliações e relatórios com dados honestos](SPEC-05D-conciliacoes-e-relatorios.md) · [05E · Reunir as configurações administrativas](SPEC-05E-configuracoes.md) · [05G · Painel de análise de conciliações e menu retrátil](SPEC-05G-painel-analise-conciliacoes.md) · [05H · Relatórios e conciliação de CBS por documento](SPEC-05H-relatorios-e-conciliacao.md) · [05I · Relatórios com a Receita lida do banco](SPEC-05I-relatorios-fonte-receita-banco.md) · [05J · Relatórios refatorados](SPEC-05J-relatorios-refatorados.md) · [05K · Créditos por seção, fornecedor, idade e evolução](SPEC-05K-creditos-fornecedores.md) · [05L · Caixa, composição dos débitos, APIs e histórico do documento](SPEC-05L-caixa-debitos-apis.md) · [05M · Dashboards](SPEC-05M-dashboards.md) |
| 06 · Acesso e liberação | [06A · Segregar matrizes, perfis e credenciais](SPEC-06A-acessos.md) · [06B · Homologar, restaurar e liberar a operação](SPEC-06B-homologacao.md) · [06C · Refletir perfis e permissões na interface](SPEC-06C-perfis-na-interface.md) · [06D · Cofre de credenciais e primeira consulta real](SPEC-06D-cofre-e-consulta-real.md) · [06E · Produção Restrita (QAS) e visualização dos dados](SPEC-06E-producao-restrita.md) · [06F · Ambiente da Receita, endereços, eventos e monitoramento](SPEC-06F-ambiente-e-endpoints.md) · [06G · Código HTTP da Receita e trilha de auditoria por consulta](SPEC-06G-auditoria-consultas.md) · [06H · Desempenho dos relatórios em volume](SPEC-06H-desempenho.md) · [06I · Consulta real de Pagamentos e Recolhimentos](SPEC-06I-feeds-financeiros-reais.md) |
| 07 · DARF opcional | [07 · Avaliar emissão futura de DARF](SPEC-07-darf-opcional.md) |

A ordem da tabela acima agrupa por fase. A ordem de execução segue o [índice SPEC](SPEC.md), que antecipa a 05A logo após a 04A.

## Referências

| Referência | Conteúdo |
| --- | --- |
| [Contrato da Receita e fontes oficiais](referencias/api-rfb/00-indice.md) | Fonte governante da integração: 18 páginas (operações, fluxo assíncrono, autenticação e schemas) com consulta de 06/12/2026 e revisão de 17/12/2026 (SPEC 02G), rotas, semântica dos dados e ambiguidades do contrato federal |
| [Conformidade com a api-rfb](referencias/conformidade-api-rfb.md) | Cada regra oficial, a SPEC que a cobre e se está implementada |
| [Contratos da aplicação e persistência](referencias/contratos-do-projeto.md) | Arquitetura, fronteiras, contratos internos e motor |
| [Testes de aceite e operação](referencias/aceite-e-operacao.md) | Matriz AT-01..AT-21, gates, segurança e recuperação operacional |
| [Registro de aceite](referencias/aceite-registro.json) | Status declarativo de cada AT (`pendente`, `implementado`, `validado`) e arquivo de teste opcional |

O registro de aceite é validado por `harness/check_acceptance.py` dentro do preflight. Um AT só pode ser marcado `implementado` ou `validado` quando aponta para um arquivo de teste existente no repositório que cita o ID do AT. Enquanto todos estiverem `pendente`, a verificação é informativa.

Decisões de arquitetura: [ADR 001 · fronteiras](../decisions/001-fronteiras.md), [ADR 002 · cobertura](../decisions/002-cobertura.md) e [ADR 020 · acesso por empresa](../decisions/020-acesso-por-empresa.md) (a 06A depende de 05E e 05J, não mais da 05B). Estado revisado: [STATE](../memory/STATE.md).
