# SPEC 02D · Adotar o formato oficial dos arquivos e a autenticação real

[Mapa das entregas](SPEC.md) · [Requisitos do produto](PRD.md)

**Entrega.** Parser dos quatro arquivos no formato publicado pela Receita, validado contra os schemas oficiais fixados por hash, e provedor de token real desligado por padrão.

**Entrada.** [02B · Baixar e validar os quatro arquivos oficiais](SPEC-02B-download-rfb.md) · [02C · Reconstruir histórico e declarar cobertura](SPEC-02C-cobertura.md).

**Rastreabilidade.** RF-05, RF-06, RF-12. Cenários associados: AT-05, AT-06, AT-07, AT-08, AT-19. Os critérios abaixo delimitam a parcela verificada nesta etapa.

**Pontos de partida no repositório.** apps/api/cbs/rfb.py, apps/api/cbs/rfb_feeds.py, apps/api/cbs/rfb_download.py, apps/api/cbs/rfb_simulator.py, contracts/rfb-endpoints.json, contracts/schemas/rfb, apps/persistence (RfbFactVersion).

## Por que esta entrega existe

A aplicação deve consumir a API descrita em [api-rfb](referencias/api-rfb/00-indice.md) (18 páginas, consulta de 06/12/2026), que passa a ser a fonte governante do contrato. A 02A a 02C foram entregues contra um formato **sintético** (`sint-2`) e um simulador. A comparação com as páginas oficiais mostra que o formato implementado não é o publicado, então a integração só funciona com a Receita depois desta entrega.

| Aspecto | Antes desta entrega (`sint-2`) | Publicado pela Receita | Fonte |
| --- | --- | --- | --- |
| Estrutura do arquivo | Plana: `registros[]` com `metrica`, `valor`, `pa` | Aninhada: `apuracao[]` → `debitos[]` ou `creditos[]` ou `pagamentos[]`, com valores em `cbs` ou `composicao[]` | [02](referencias/api-rfb/02-debitos.md) a [05](referencias/api-rfb/05-recolhimentos.md) |
| PA | `AAAA-MM` | `MM/AAAA` (`^(0[1-9]\|1[0-2])\/\d{4}$`) | [12](referencias/api-rfb/12-schema-debito.md) |
| `ni` | `^[0-9A-Z]{8}$` | `^\d{8}$` | [12](referencias/api-rfb/12-schema-debito.md) |
| `niConsumidor` | Opcional, 8 posições | Obrigatório, `^(\d{11}\|\d{14})$` (11 ou 14 dígitos) | [12](referencias/api-rfb/12-schema-debito.md) |
| Datas dos itens | `atualizadoEm` opcional | `emissao`, `registro`, `atualizacao` obrigatórios (date-time) em débitos e créditos | [12](referencias/api-rfb/12-schema-debito.md) |
| Métricas | Uma por registro | Várias por item: `apurado`, `saldoDevedor`, `extinto`, `suspenso`, `excedente`, etc. | [02](referencias/api-rfb/02-debitos.md) |
| Schemas | Gerados localmente; hash oficial `PENDENTE` | Draft 2020-12, versão 1.0.0, quatro JSON publicados | [00](referencias/api-rfb/00-indice.md) |
| Autenticação | Provedor simulado; real inexistente | OAuth2 client credentials em `POST /token`, validade de 1 h, limite de 2 tokens por hora | [11](referencias/api-rfb/11-receita-integra.md) |

## Implementação

1. Obter os quatro schemas JSON oficiais (links nas páginas 12 a 15) e fixar revisão, data da consulta e SHA-256 no manifesto, substituindo `oficial: PENDENTE`. É download de documento público, sem credencial nem dado fiscal. Se o conteúdo baixado divergir do descrito nas páginas, registrar a divergência antes de seguir.
2. Escrever o parser do formato oficial: validar com Draft 2020-12 e verificação de `format`, ler números como Decimal e normalizar para fatos versionados. PA `MM/AAAA` vira `AAAA-MM`. Preservar `origem` e `documento` (modelo) como códigos originais. A identidade do débito/crédito é ambiente, raiz, PA, origem, documento, chave e métrica. A do financeiro é feed, tipo, `numeroDARF` (17 dígitos, texto), sequencial, PA e perspectiva.
3. Usar `atualizacao` como data da versão oficial em débitos e créditos. Em pagamentos e recolhimentos não há data por item: versionar por lote, `geradoEm` e hash do conteúdo, como já prevê a [SPEC 02C](SPEC-02C-cobertura.md).
4. Manter o mapa de métricas e caminhos em [contratos-do-projeto](referencias/contratos-do-projeto.md). Campo opcional omitido não é o mesmo que zero ou `null`. Aplicar a omissão de zeros só onde a página do feed a declara.
5. Implementar o provedor de token real: client credentials, cache por ambiente e credencial, renovação por um único worker por vez e orçamento de 2 tokens por hora separado das 4 aberturas por dia e por feed. Segredo e token ficam fora de log, rastro e navegador. O modo real continua desligado por padrão e só alcança hosts de uma lista aprovada.
6. Mapear os códigos HTTP e de negócio publicados. Abertura: 400, 401 e 500 com `codigoErro` e `mensagemErro`. Situação: 400, 401, 404 e 500. Download: 401 `NAO_AUTORIZADO`, 404 `ARQUIVO_INDISPONIVEL`, 500 `ERRO_INTERNO`. Mais 403 (autorização insuficiente) e 429 (limitação) da Receita Integra. Situação desconhecida preserva a evidência e não promove arquivo.
7. Gerar as fixtures sintéticas já no formato oficial, a partir dos exemplos publicados, sanitizados e sem identificadores reais. Lotes `sint-2` já promovidos permanecem legíveis, sem apagar nem reescrever dados. Atualizar `contracts/rfb-endpoints.json` com o endpoint de token, os limites, `niConsumidor` e as divergências de DARF.

## Contrato desta entrega

Entrada: bytes íntegros do arquivo e o contexto do tíquete. Saída: lote com fatos normalizados, hash, revisão do schema e, em falha, o caminho JSON do erro. Não há rota pública nova, e `GET /api/v1/cobertura` não muda. A resposta HTTP 201 da abertura (`tiqueteSolicitacao`, `tEASegundos`, com −1 para estimativa indisponível) tem formato próprio e não se confunde com o arquivo.

A identificação do consumidor por `niConsumidor` é tratada à parte da raiz da empresa (`ni`). A regra de CNPJ alfanumérico do SAP não se estende ao arquivo oficial, cujo `ni` é numérico.

## Contrato da Receita (api-rfb)

Fontes: schemas [12](referencias/api-rfb/12-schema-debito.md) a [15](referencias/api-rfb/15-schema-recolhimento.md) (Draft 2020-12, 1.0.0, objetos fechados, `format` verificado).

- `vencimento` **muda conforme o arquivo**: em pagamentos, date-time no RAD (tipo 1) e date no PCONT (tipo 2); em **recolhimentos**, date, embora o tipo seja RAD.
- `niConsumidor` é obrigatório, com 11 ou 14 dígitos. O pacote não define seu significado. Tratá-lo como titular da credencial, possivelmente procurador, é **hipótese nossa** a confirmar; ele nunca define o escopo.

**Divergência na fonte.** As páginas [00](referencias/api-rfb/00-indice.md) e [14](referencias/api-rfb/14-schema-pagamento.md) informam que o exemplo de pagamentos passa no schema. Com a verificação de formato ligada ele falha: o exemplo traz o `vencimento` RAD só com data. O schema prevalece ([ADR 013](../decisions/013-contrato-oficial-rfb.md)), e por isso o primeiro critério continua aberto. Confirmar na [06B](SPEC-06B-homologacao.md).

## Critérios de aceite

- [ ] Os quatro exemplos oficiais de arquivo (débito, crédito, pagamento, recolhimento), sanitizados, passam no parser e geram fatos com PA `AAAA-MM`, `origem`, `documento` e `chave` preservados. *Não marcado: débito, crédito e recolhimento passam (`test_rfb_oficial.py`), mas o exemplo publicado de pagamentos traz `vencimento` RAD como date e falha no próprio schema com verificação de formato; a fixture foi derivada com date-time ([ADR 013](../decisions/013-contrato-oficial-rfb.md), divergência 1).*
- [x] Remover `saldoDevedor` do débito ou `naoUtilizado` do crédito falha mesmo com valor zero. Origem fora da enumeração falha e o bruto é guardado. Pagamento PCONT com `chaveDFE`, RAD sem `niAdquirente`, recolhimento tipo 2 ou sem `niFornecedor` e vencimento com o formato trocado (date no RAD, date-time no PCONT) falham. *Evidência de software: `test_rfb_oficial.py` e `test_sync_worker.py::test_rejected_file_records_json_pointer_and_raw_hash` (bruto guardado, caminho e hash gravados).*
- [x] Dois jobs simultâneos reutilizam um token válido. Ao expirar, um único worker renova. Uma terceira solicitação na mesma hora é recusada localmente sem chamar a Receita. Logs e rastros não contêm `client_secret`, `access_token` nem a query da URL assinada. *Evidência de software com endpoint de token simulado: `test_rfb_token.py`, `rfbToken.db.test.mjs` e a verificação de logs do `harness/smoke_rfb.py`; formato real do token pendente da 06B.*
- [x] O modo real continua desligado por padrão. Ligá-lo sem credencial e sem lista de hosts falha fechado, e nenhum teste contata a Receita. *Evidência: `test_rfb_token.py` (cada variável de D3 ausente ou inválida, rede bloqueada) e `test_rfb_client.py`.*
- [x] Revisão e SHA-256 dos quatro schemas oficiais constam no manifesto. Um teste offline detecta divergência entre o schema local e o hash fixado. *Evidência: `contracts/schemas/rfb/oficial/MANIFEST.json` e `test_rfb_oficial.py::test_tampered_schema_is_detected_offline`.*

## Pendências externas

Escopos concedidos, formato exato da requisição de token e ambientes (manual Receita Integra v1.4), fuso e horário do reinício da cota diária, e a política de baseline são confirmados na [SPEC 06B](SPEC-06B-homologacao.md) com credencial autorizada. Esta entrega não os supõe.

## Passagem para a próxima etapa

Lotes em formato oficial, ainda sintéticos, com o contrato fixado por hash. Libera a 04B e a 04C sobre o formato real e prepara a 06B.

**Próximas entregas que usam este resultado.** [04A · Conciliar débito de saída até o documento](SPEC-04A-motor-debitos.md) · [04B · Separar créditos por estágio](SPEC-04B-creditos.md) · [04C · Conciliar pagamentos e recolhimentos por composição](SPEC-04C-financeiro.md) · [06B · Homologar, restaurar e liberar a operação](SPEC-06B-homologacao.md).

**Consultar ao implementar.** [Contrato federal, schemas e cobertura](referencias/api-rfb/00-indice.md) · [Receita Integra](referencias/api-rfb/11-receita-integra.md) · [Fluxo assíncrono](referencias/api-rfb/01-fluxo-assincrono.md) · [Testes e gates](referencias/aceite-e-operacao.md)
