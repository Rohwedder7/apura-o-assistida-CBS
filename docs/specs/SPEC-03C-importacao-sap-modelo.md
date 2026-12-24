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

## Contrato do código SAP (F2)

`PUT /api/companies/{company_id}/sap-code` com `{"code": "0001"}` grava o código da **raiz** da empresa e responde `{baseCnpj, sapCode}`. Texto de 4 letras ou números, normalizado para maiúsculas; zeros à esquerda contam e número em JSON é recusado. Política `ADMIN_ESCOPO`: 401 sem sessão; 403 para OPERADOR (mesmo com Operação) e para ADMIN com vínculo de Leitura; 404 "Empresa não encontrada" para ADMIN sem vínculo, igual ao inexistente; 422 de formato; 409 se o código já é de outra raiz, sem dizer qual. `GET /api/companies` traz `sapCode` (ou `null`), igual na matriz e nas filiais, só das raízes vinculadas.

## Contrato do envio (F3)

`POST /api/v1/importacoes` com `contexto` = `{"environment": "demo", "baseCnpj": "...", "layoutVersion": "sap-nfe-1"}`, sem mapeamento, só XLSX. A API copia o código SAP da raiz para as opções do rascunho; por isso o worker não consulta cadastro e a releitura dá o mesmo resultado. Reenvio idêntico devolve o mesmo `importId`; código trocado gera outro rascunho.

- Recusas antes de gravar o arquivo: 403 para vínculo de Leitura, 404 sem vínculo, 413 acima de 25 MiB, 415 `PLANILHA_NAO_SUPORTADA`, 422 `EMPRESA_SEM_CODIGO_SAP` e 422 `RAIZ_NAO_SUPORTADA_SAP` (raiz com letras: os CHECKs do staging só aceitam dígitos).
- Prévia: os campos novos (`empresaCodigo`, `operacao`, `cfop`, `numeroNf`, `valorTotal`) só aparecem neste layout. `podeConfirmar` é sempre `false` e `POST .../confirmacoes` responde 422 `CONFIRMACAO_INDISPONIVEL` até a F4.
- Aceitos: Número NFe, CFOP e valores digitados como número no Excel (não perdem informação) e Saída/Entrada sem acento ou em outra caixa. O dígito verificador da chave não é conferido.

## Fatias

| Fatia | Conteúdo | Situação |
| --- | --- | --- |
| F1 | Rota do modelo, página `/importacoes`, item de navegação, download | Implementada |
| F2 | `SapCompanyCode(code VARCHAR(4) PK, baseCnpj UNIQUE)`, `PUT /api/companies/{id}/sap-code`, campo na tela de empresas | Implementada |
| F3 | Envio com layout `sap-nfe-1` (demo, sem mapeamento, aba NFe), prévia e erros na tela | Implementada |
| F4 | Confirmação pela tela | Pendente |

**Regras bloqueantes da F3.** Empresa em texto, 4 caracteres, conhecida e da raiz do envio (mesmo erro para código desconhecido e de outra raiz). Período MM/AAAA em texto. Número da NF com 1 a 9 dígitos, igual ao embutido na chave. Chave com 44 dígitos em texto, modelo 55. Operação Saída ou Entrada. CFOP de 4 dígitos: 1, 2 ou 3 = Entrada; 5, 6 ou 7 = Saída. Valores com 2 casas, não negativos. Coluna extra é erro.

**Persistência da F3.** Atributos novos em `SapImportRow`, em colunas anuláveis; `SapFact` não muda. A Entrada usa a métrica própria `CBS_ENTRADA_INFORMADA` e nunca soma em débito. O hash de staging do `sap-sint-1` fica igual, com teste golden.

**Troca de código (regra para a F4).** A confirmação deve recusar o rascunho cujo código gravado nas opções não seja mais o da raiz e pedir novo envio. Padrão seguro adotado na F3; a prévia continua legível.

**F4.** Totais de Saída e Entrada separados. Modo e abrangência sem opção pré-marcada.

## Critérios de aceite

- [x] F1: o modelo reaberto tem as 8 colunas em ordem, em formato texto e sem linha de dados, e passa no `detect_format` e no leitor do worker. *`test_sap_modelo.py`.*
- [x] F1: sem sessão = 401; qualquer sessão baixa; a rota está na política central. *`test_sap_modelo.py`, `test_acesso_empresa.py`.*
- [x] F1: `/importacoes` aparece na navegação dos dois perfis, baixa o arquivo pela mesma origem e avisa que o envio não existe e que só dados fictícios são permitidos. *`importacao-sap-03c.test.ts`, inspeção em 320/390/768/1440.*
- [x] F2: um código por raiz e uma raiz por código, inclusive em concorrência; só ADMIN com vínculo de Operação altera; a listagem não traz código de raiz sem vínculo. *`sapCode.db.test.mjs`, `migration.db.test.mjs`, `test_acesso_empresa.py`, `codigo-sap-03c.test.ts`, inspeção em 320/390/768/1440.*
- [x] F3: cada regra bloqueante tem teste com aba, linha e coluna; a mensagem não revela código de outra empresa; o golden do `sap-sint-1` não muda. *`test_sap_nfe.py`, `test_importacao_nfe_api.py`, `test_sap_golden_sint1.py`, `sap.db.test.mjs`, `migration.db.test.mjs`, `importacao-sap-03c.test.ts`, smoke com sap-worker e inspeção em 390/768/1440.*
- [ ] F4: a confirmação exige escolha de modo e abrangência e mostra Saída e Entrada sem somá-las.

## Fora do escopo

Conciliar o lote importado (04A-2b e [04B](SPEC-04B-creditos.md)), ambiente real, dados reais do SAP, CSV no layout novo e documentos que não são NF-e 55.

## Andamento (para retomada)

- **F1 (2026-12-24).** Vermelho antes: coleta de `test_sap_modelo.py` (módulo ausente) e 2 falhas na web (módulo ausente e lista de navegação). Resultados no [STATE](../memory/STATE.md). Smoke em projeto Docker descartável (`cbs-smoke-03c`, removido): 401 sem sessão, 200 pelo nginx e arquivo baixado pelo navegador com o mesmo sha256 do obtido por `curl`.
- **F2 (2026-12-24).** Migration `202612240001_codigo_sap_empresa` (aditiva, `Company` intacta) e `rollback-0022.sql`, que aborta se houver código cadastrado. Vermelho antes: 15 testes na API, 1 na validação da persistência, 5 contra PostgreSQL e o módulo ausente na web. Smoke em projeto Docker descartável (`cbs-smoke-03cf2`, removido). Resultados no [STATE](../memory/STATE.md).
- **Pendências da F2.** Quem alterou o código e o valor anterior não ficam registrados: o CHECK de `AccessAudit.acao` não admite ação nova sem outra migration. Não há como apagar um código pela tela, só trocar.
- **F3 (2026-12-24).** Migration `202612240002_sap_nfe_staging` (cinco colunas anuláveis em `SapImportRow`, com CHECKs) e `rollback-0023.sql`, que aborta enquanto houver rascunho `sap-nfe-1`. `SapFact` intacta. Vermelho antes: módulo ausente e 12 falhas na API; 1 na validação e 3 contra PostgreSQL na persistência; exportações ausentes na web. Smoke em projeto Docker descartável (`cbs-smoke-03cf3`, removido): arquivo de duas filiais com Saída e Entrada validado pelo sap-worker, arquivo com erros bloqueado e nenhum `SapImport` ou `SapFact` gravado. Resultados no [STATE](../memory/STATE.md).
- **Pendência da F3.** Escolher e enviar o arquivo pelo seletor do navegador não foi exercitado de ponta a ponta: o envio foi testado por HTTP e a tela, pela URL do resultado.
- **Para a F4.** Lotes `sap-sint-1` e `sap-nfe-1` no mesmo PA caem em `LAYOUTS_SAP_MULTIPLOS`, e a cobertura aceita até 24 competências.
- **Próxima ação.** F4: confirmação pela tela, com a regra de troca de código acima.
