# Conformidade com a api-rfb

Cada regra do pacote [api-rfb](api-rfb/00-indice.md) (consulta de 06/12/2026), a SPEC que a descreve e a situação no código em 07/12/2026. O pacote prevalece sobre este resumo.

**Situação:** `feito` = implementado e testado só contra o simulador; nada foi homologado com a Receita. `parcial` e `falta` = pendência.

| Regra oficial | Página | SPEC | Situação |
| --- | --- | --- | --- |
| Quatro aberturas por POST, raiz de 8 dígitos, `urlRetorno` vazia, 201 com tíquete e `tEASegundos` | 02–05 | [02A](../SPEC-02A-consulta-rfb.md) | feito |
| Situação por GET, cinco estados, expiração em 200, situação desconhecida não promove | 06 | [02A](../SPEC-02A-consulta-rfb.md) | feito |
| Limite de processamento de 240 minutos | 01 | [02A](../SPEC-02A-consulta-rfb.md) | feito |
| 4 aberturas por dia, por credencial e feed | 10 | [02A](../SPEC-02A-consulta-rfb.md) | parcial: limite local 2; fuso do reinício desconhecido |
| Callback com HTTPS, `HEAD` e origem publicada (opcional) | 01, 10 | [02A](../SPEC-02A-consulta-rfb.md) | falta: só polling |
| Link com Bearer e download sem Bearer; erros 401, 404 e 500 | 07 | [02B](../SPEC-02B-download-rfb.md) | feito |
| Janela de 48 horas | 07, 10 | [02B](../SPEC-02B-download-rfb.md) | feito |
| Recuo de até 8 dias, janela do mês atual sem histórico, lacuna entre consultas | 10 | [02C](../SPEC-02C-cobertura.md) | falta: janela e hiato não calculados |
| `apuracao` vazia preserva os fatos | 02–05, 10 | [02C](../SPEC-02C-cobertura.md) | feito |
| Quatro schemas fechados, com `format` | 12–15 | [02D](../SPEC-02D-contrato-oficial.md) | feito; exemplo oficial de pagamentos falha no schema |
| Token OAuth2 em `POST /token`, 1 hora, 2 por hora, renovação única | 11 | [02D](../SPEC-02D-contrato-oficial.md) | parcial: formato da requisição não confirmado; modo real desligado |
| Datas, fornecedor e chave de DF-e visíveis na conferência | 02, 04, 05 | [02E](../SPEC-02E-leitura-rfb.md) | parcial: gravados, não expostos |
| Chave de documento de 1 a 100 caracteres | 12, 13 | [03A](../SPEC-03A-leitura-sap.md), [04A](../SPEC-04A-motor-debitos.md) | parcial: gravada na ingestão; SAP e motor aceitam só 44 dígitos |
| Métricas de débito e origem como dimensão | 02, 12 | [04A](../SPEC-04A-motor-debitos.md) | parcial: gravadas; motor ainda não lê os fatos oficiais |
| Estágios do crédito | 03, 13 | [04B](../SPEC-04B-creditos.md) | parcial: gravados; sem comparação |
| Composição por DARF, sequencial e perspectiva | 04, 05, 14, 15 | [04C](../SPEC-04C-financeiro.md) | parcial: gravada; sem comparação |
| Par `client_id`/`client_secret` com representação da empresa | 11 | [06A](../SPEC-06A-acessos.md) | falta: uma credencial para todas as raízes |
| 403 auditado por matriz e operação | 11 | [06A](../SPEC-06A-acessos.md) | parcial: código gravado na solicitação |
| Segredo, token e URL assinada fora de logs e do navegador | 07, 10, 11 | [02B](../SPEC-02B-download-rfb.md), [06A](../SPEC-06A-acessos.md) | feito |
| Geração de DARF RAD e PCONT | 08, 09, 16, 17 | [07](../SPEC-07-darf-opcional.md) | falta, por decisão: fase opcional |
