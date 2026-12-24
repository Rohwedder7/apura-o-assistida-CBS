# SPEC 03C · Importar as notas do SAP com arquivo modelo

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md) · [ADR 021](../decisions/021-layout-sap-nfe.md)

**Entrega.** O usuário baixa uma planilha modelo, preenche uma linha por nota, envia pela tela, confere a prévia e confirma o lote SAP.

**Entrada.** [03A · Ler, mapear e pré-validar CSV e Excel](SPEC-03A-leitura-sap.md) e [03B · Confirmar, corrigir e substituir lote SAP](SPEC-03B-promocao-sap.md).

**Rastreabilidade.** RF-03, RF-04. Classe de UI **U2** (rota nova, sem token nem componente novo). Só ambiente `demo` e dados sintéticos.

## Decisões do usuário (Fiscal, 2026-12-24)

1. O código de 4 dígitos é da empresa (matriz, raiz de 8) e vale para as filiais. A CBS é por empresa.
2. Uma linha por nota. Chave repetida na mesma operação bloqueia. A mesma chave como Saída numa filial e Entrada noutra é permitida.
3. Devolução entra com valor positivo e com CFOP e operação próprios. Notas canceladas ficam fora do arquivo. Valor negativo e modelo diferente de 55 bloqueiam.
4. Período é MM/AAAA, o mês informado pelo SAP, sem comparação com a data da chave.

## Contrato do arquivo (layout `sap-nfe-1`)

Aba **NFe**, cabeçalho na linha 1, nesta ordem: `Empresa | Período | Número NFe | Chave de Acesso | Operação | CFOP | Valor Total da Nota | Valor CBS`. Todas as colunas em formato texto. O dono dos nomes é `apps/api/cbs/sap_modelo.py`.

`GET /api/v1/importacoes/modelo` devolve o XLSX (política `SESSAO`, `no-store`, igual para todos), com a aba NFe só com o cabeçalho e a aba **Instruções** com formatos, regras e exemplos fictícios.

## Fatias

| Fatia | Conteúdo | Situação |
| --- | --- | --- |
| F1 | Rota do modelo, página `/importacoes`, item de navegação, download | Implementada |
| F2 | `SapCompanyCode(code VARCHAR(4) PK, baseCnpj UNIQUE)`, `PUT /api/companies/{id}/sap-code`, campo na tela de empresas | Pendente |
| F3 | Envio com layout `sap-nfe-1` (demo, sem mapeamento, aba NFe), prévia e erros na tela | Pendente |
| F4 | Confirmação pela tela | Pendente |

**Regras bloqueantes da F3.** Empresa em texto, 4 caracteres, conhecida e da raiz do envio (mesmo erro para código desconhecido e de outra raiz). Período MM/AAAA em texto. Número da NF com 1 a 9 dígitos, igual ao embutido na chave. Chave com 44 dígitos em texto, modelo 55. Operação Saída ou Entrada. CFOP de 4 dígitos: 1, 2 ou 3 = Entrada; 5, 6 ou 7 = Saída. Valores com 2 casas, não negativos. Coluna extra é erro.

**Persistência da F3.** Atributos novos em `SapImportRow`, em colunas anuláveis; `SapFact` não muda. A Entrada usa a métrica própria `CBS_ENTRADA_INFORMADA` e nunca soma em débito. O hash de staging do `sap-sint-1` fica igual, com teste golden.

**F4.** Totais de Saída e Entrada separados. Modo e abrangência sem opção pré-marcada.

## Critérios de aceite

- [x] F1: o modelo reaberto tem as 8 colunas em ordem, em formato texto e sem linha de dados, e passa no `detect_format` e no leitor do worker. *`test_sap_modelo.py`.*
- [x] F1: sem sessão = 401; qualquer sessão baixa; a rota está na política central. *`test_sap_modelo.py`, `test_acesso_empresa.py`.*
- [x] F1: `/importacoes` aparece na navegação dos dois perfis, baixa o arquivo pela mesma origem e avisa que o envio não existe e que só dados fictícios são permitidos. *`importacao-sap-03c.test.ts`, inspeção em 320/390/768/1440.*
- [ ] F2: um código por raiz e uma raiz por código; só ADMIN altera.
- [ ] F3: cada regra bloqueante tem teste com aba, linha e coluna; a mensagem não revela código de outra empresa; o golden do `sap-sint-1` não muda.
- [ ] F4: a confirmação exige escolha de modo e abrangência e mostra Saída e Entrada sem somá-las.

## Fora do escopo

Conciliar o lote importado (04A-2b e [04B](SPEC-04B-creditos.md)), ambiente real, dados reais do SAP, CSV no layout novo e documentos que não são NF-e 55.

## Andamento (para retomada)

- **F1 (2026-12-24).** Vermelho antes: coleta de `test_sap_modelo.py` (módulo ausente) e 2 falhas na web (módulo ausente e lista de navegação). Resultados no [STATE](../memory/STATE.md). Smoke em projeto Docker descartável (`cbs-smoke-03c`, removido): 401 sem sessão, 200 pelo nginx e arquivo baixado pelo navegador com o mesmo sha256 do obtido por `curl`.
- **Próxima ação.** F2.
