# ADR 014 · Relatórios e conciliação de CBS por documento (SPEC 05H)

Status: proposta da fatia 05H, aguarda revisão. Evidência de software sobre cenário sintético; **nenhuma premissa fiscal abaixo foi aprovada pelo Fiscal** (`aprovacaoFiscal = NAO_APROVADA` em toda resposta).

## Contexto

O usuário pediu `/relatorios` com Créditos, Débitos, Saldo da apuração e Conciliação Receita × SAP, cada indicador abrindo a lista exata de documentos que o compõe. O retorno da Receita é por documento; não há total de período oficial no pacote [api-rfb](../specs/referencias/api-rfb/00-indice.md). O SAP ainda não tem layout real nem rota de upload para os campos necessários.

## Decisões

- **D1 · Fonte da tela.** *Substituída pela SPEC 05I / ADR 015: a Receita passa a ser lida do banco.* Arquivos sintéticos **no formato oficial** (`fixtures/relatorios/<raiz>/rfb-{debitos,creditos}.json`) passam por `rfb_oficial.OfficialCatalog.parse` sem alterar schemas. Os fatos persistidos não alimentam a tela: o `knownAt` do banco não é determinístico, a cobertura real nunca é COMPLETA (ADR 008/010), o que tornaria "só Receita"/"só SAP" indemonstráveis, e cada teste exigiria uma sincronização. O painel de cobertura real continua na página, rotulado como independente.
- **D2 · Contrato SAP `sap-rel-1`** (`cbs/sap_relatorio.py`, Pydantic estrito e frozen): `itemId`, `chaveAcesso` (44 dígitos, texto), `numeroNf` (texto, 1..9 dígitos, opcional), `tipoOperacao` (ENTRADA/SAIDA), `cnpjParceiro` (texto ou null), `valorCbs` e `creditoApropriado` (texto decimal → `Decimal`; número binário recusado). Recusa o lote: apropriado em SAIDA ou sem `colunaApropriacao`, e o mesmo `itemId` em documentos distintos. `FonteSap` é um protocolo; o adaptador atual é sintético. **Sem rota de upload.**
- **D3 · Identidade e N:1.** (matriz, PA, natureza, métrica, chave); `docId = sha256("raiz|pa|natureza|chave")[:32]`. Itens distintos somados por chave com as linhas visíveis; `itemId` repetido = AMBIGUO.
- **D4 · Situação da apuração** (primeira regra que casa): item repetido; atributos SAP conflitantes; mais de um registro da Receita; origem ≠ 0 (NAO_COMPARAVEL); conciliado/divergente (delta = SAP − Receita, tolerância 0,00); um lado só com alguma fonte não COMPLETA = COBERTURA_PENDENTE com lado observado; só SAP; só Receita.
- **D5 · Situação da apropriação** (só ENTRADA, independente da apuração): ambíguo; origem sem regra; sem linha/coluna/valor = "apropriação SAP não informada"; valor em só parte das linhas = não informada (`APROPRIACAO_PARCIAL_NAS_LINHAS`, sem somar parcial); corte do lote ≠ corte do escopo = NAO_COMPARAVEL; sem registro da Receita = cobertura pendente ou só SAP; ambos = delta SAP − `CREDITO_APROPRIADO`.
- **D6 · Ausência x zero** (ADR 013 D9): opcional omitido em registro existente = 0,00 `OMITIDO_ZERO`, visível; sem registro ou sem linha = null; indicador sem documento com valor = null.
- **D7 · Número e parceiro.** *Passa a valer por diretiva do usuário e foi detalhada no ADR 015 D7 (motivo da ausência, prefixo 000, modelo coerente); confirmação do Fiscal pendente.* O SAP informado tem precedência. Sem SAP, número derivado de `chave[25:34]` só com chave de 44 dígitos e modelo 55/65 coerente; parceiro derivado de `chave[6:20]` só em ENTRADA e com raiz diferente da matriz ("CNPJ emitente, derivado da chave"). `niConsumidor` nunca é usado nem exposto.
- **D8 · Totais.** Todo total de período é calculado pela aplicação (`origemCalculo = CALCULADO_PELA_APLICACAO`) com campo e fórmula. Estágios não são somados entre si; crédito não é compensado com débito; não há indicador líquido. "Apropriado pela Receita" e "saldo disponível para utilização (saldo credor)" são indicadores distintos.
- **D9 · Filtro e composição num só lugar** (`filtrar` e `composicao` em `cbs/relatorios.py`), usados pelo resumo e pela lista; o teste de API soma `contribuicao` de todas as páginas e confere com o indicador.
- **D10 · Motor de débitos não generalizado** (mudaria hash e testes); paridade de status e delta coberta por teste.
- **D11 · Interface.** `/relatorios` sem a barra de contexto da demonstração (`fiscal: false`), com faixa própria; estado na URL (`visao, raiz, pa, operacao, parceiro, chave, nota, situacao, indicador, pagina, doc`); nenhum componente, token ou gráfico novo.

## Campos: o que existe e o que falta

| Campo | Receita | SAP hoje (`sap-sint-1`/`SapFact`) | Nesta entrega |
| --- | --- | --- | --- |
| estágios, origem, modelo, chave, `valueSource`, ponteiro | persistidos e na rota `rfb-facts` | n/a | via parser |
| `emissao`, `registro` | em `attributes`, fora da rota 02E | n/a | via parser; expor quando a fonte for o banco |
| número da NF | não existe | não existe | `sap-rel-1`; senão derivado da chave |
| CNPJ do parceiro | não existe | não existe | `sap-rel-1`; na entrada, emitente derivado |
| tipo de operação | feed (débito/crédito) | constante DEBITO | `sap-rel-1` |
| crédito apropriado SAP | n/a | não existe | `sap-rel-1` |

Os quatro campos SAP ausentes exigirão migration na fase de upload.

## Pendências fiscais

Soma N:1, identidade por chave, origem diferente de 0, sinal/estorno, tolerância 0,00, derivação de número e parceiro pela chave (sem fonte no pacote api-rfb), rótulos, somas por período e layout/homologação da coluna de apropriação.

## Riscos

- Cobertura sintética confundida com a real: rótulos distintos ("Declarada pelo cenário sintético" x "Cobertura real no banco").
- Classificação duplicada com o motor; a paridade cobre só débito apurado.
- Chave e parceiro trafegam na URL e na query (logs de nginx/uvicorn): aceitável só com dados sintéticos; revisar antes de dados reais.

## Recuperação

Tudo é aditivo e somente leitura; não há banco a reverter. Rollback: remover os arquivos novos e o `include_router`, os dois códigos em `cbs/jobs.py`, e restaurar `routes.ts`, `pages/reports/*`, DESIGN.md, o índice de specs e `harness/test_verify.py`.
