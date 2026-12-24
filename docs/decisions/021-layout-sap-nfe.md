# ADR 021 · Layout SAP por nota (`sap-nfe-1`) e arquivo modelo

Status: regras decididas pelo usuário (Fiscal) em 2026-12-24. Implementado: D1 e D2 (F1), D3 (F2), D4 a D7 (F3) e a confirmação do lote (F4) da [SPEC 03C](../specs/SPEC-03C-importacao-sap-modelo.md). Complementa o [ADR 009](009-leitura-sap-rascunho.md) e o [ADR 010](010-promocao-sap.md).

## Contexto

O layout `sap-sint-1` tem quatro colunas e exige que o operador mapeie cabeçalhos. O usuário definiu as colunas do arquivo e pediu um modelo para baixar e preencher.

## Decisões

- **D1 · Modelo gerado pela API.** `GET /api/v1/importacoes/modelo` (política `SESSAO`) gera o XLSX com o openpyxl, já dependência. `cbs/sap_modelo.py` é o dono único dos nomes, da ordem e da aba; o leitor da F3 usa o mesmo módulo, então modelo e leitura não divergem.
- **D2 · Texto por coluna, sem linhas vazias.** O formato texto fica no estilo da coluna. Pré-formatar células criaria linhas vazias, que o leitor conta como ignoradas. Colar com a formatação de origem ainda pode trocar o tipo: a instrução pede Colar valores, e a F3 bloqueia chave numérica.
- **D3 · Código SAP por matriz.** Um código de 4 caracteres por raiz de 8, válido para as filiais, em tabela própria (F2). Não é atributo do estabelecimento. As unicidades do banco (código e raiz) decidem a concorrência. Só ADMIN com vínculo de Operação altera (`ADMIN_ESCOPO`, [ADR 020](020-acesso-por-empresa.md)). Trocar o código vale para as importações seguintes; os lotes gravados são identificados pela raiz, não guardam o código e não mudam.
- **D4 · Uma linha por nota.** Identidade = chave + operação. Repetição na mesma operação bloqueia; Saída e Entrada com a mesma chave (transferência entre filiais) são aceitas.
- **D5 · Sem sinal negativo.** Devolução tem valor positivo e CFOP e operação próprios. Canceladas ficam fora. Negativo e modelo diferente de 55 bloqueiam.
- **D6 · Período do SAP.** MM/AAAA informado pelo SAP, sem comparação com a data da chave.
- **D7 · Entrada separada do débito.** A CBS de Entrada usa a métrica `CBS_ENTRADA_INFORMADA` e nunca soma em débito. `sap-sint-1` continua aceito, com o mesmo hash.

## Consequências

- O arquivo é o mesmo para todas as empresas e não contém dado de nenhuma; por isso não há auditoria de exportação nem escopo.
- Mudar nome ou ordem de coluna exige versão nova do layout.
- O rascunho guarda o código usado na leitura. A confirmação o compara com o da raiz sob `FOR SHARE` e recusa com `CODIGO_SAP_ALTERADO` (F4).
- Reversão da F4: voltar as imagens anteriores. Não há migration; os lotes gravados são append-only e permanecem.
- Reversão da F3: `rollback-0023.sql`, que aborta enquanto houver rascunho `sap-nfe-1`, e a volta das imagens anteriores.
- Reversão da F2: `rollback-0022.sql`, que aborta enquanto houver código cadastrado, e a volta das imagens anteriores.
- Reversão da F1: retirar a rota, a entrada na política, a página e o módulo. Não há migration nem dado gravado.
