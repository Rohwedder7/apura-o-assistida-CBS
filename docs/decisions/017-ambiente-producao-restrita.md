# ADR 017 · Ambiente da Receita na implantação, Produção Restrita como padrão (SPEC 06E)

Status: proposta da fatia 06E, aguarda revisão. Complementa o [ADR 016](016-cofre-credenciais-consulta-real.md) e revisa o D3 do [ADR 013](013-contrato-oficial-rfb.md) (URLs configuráveis).

## Contexto

Com a conexão validada (teste de conexão com sucesso em `https://api.receitafederal.gov.br/token`), o usuário pediu para trazer os dados do ambiente de testes da Receita. A documentação pública da Receita (`apuracao-cbs/debito.html` e `download.html` §4) informa: Produção = `https://api.receitafederal.gov.br/apuracao-cbs/v2`; Produção Restrita = `https://api.receitafederal.gov.br/prr-apuracao-cbs/v2`, no mesmo host. O endpoint de token não aparece nessas páginas; o host do arquivo (URL pré-assinada) segue não documentado. A 06D fixava `producao` em toda parte e gravava a credencial com esse escopo num cofre cujo root já foi revogado.

## Decisões

- **D1 · Ambiente escolhido na implantação.** `CBS_RFB_AMBIENTE` ∈ {`homologacao`, `producao`}; ausente = `homologacao` (Produção Restrita, rótulo "Produção Restrita (QAS)"). Produção só por escolha explícita (`CBS_RFB_AMBIENTE=producao sh scripts/cbs-real.sh up`). Valor desconhecido: o `rfb-worker` não sobe e a API trata como modo real desligado. O navegador nunca escolhe ambiente para consultar.
- **D2 · URLs pareadas no código.** `REAL_BASE_URLS` liga `homologacao` a `/prr-apuracao-cbs/v2` e `producao` a `/apuracao-cbs/v2`; o token é `https://api.receitafederal.gov.br/token` nos dois. `CBS_RFB_ENVIRONMENT`, `CBS_RFB_BASE_URL`, `CBS_RFB_TOKEN_URL` e `CBS_RFB_API_HOSTS` deixam de existir e, se presentes, falham na partida: nenhuma configuração cruza ambientes.
- **D3 · Uma credencial, escopo `producao` mantido.** O mesmo par `client_id`/`client_secret` serve aos dois ambientes (mesmo endpoint de token). A linha `RfbCredential` (CHECK `environment = 'producao'`), o caminho `cbs-kv/data/rfb/producao/{ref}` e a derivação `sha256("producao|" + clientId)` continuam iguais: `producao` aqui é o nome do espaço da credencial, não o ambiente da consulta. Motivo: o root do cofre está revogado (as políticas `rfb/producao/*` não podem ser alteradas sem recriar o cofre) e a credencial real já está cadastrada. Consequência: sem migration, sem recriar o cofre, sem recadastro.
- **D4 · Dados por ambiente.** Jobs, solicitações, cota, orçamento de token e lotes usam o ambiente ativo (`homologacao` para QAS). `RFB_TOKEN_TEST` aceita `homologacao|producao` (nunca `demo`). Um worker nunca reclama job de outro ambiente.
- **D5 · Visualização.** `/relatorios` lê cada ambiente do banco pelo mesmo `FonteReceitaBanco`. Ambientes reais: só ADMIN, só o lado Receita (SAP "não disponível", conciliação pendente), sem SAP sintético, sem misturar com a demonstração; o seletor lista Demonstração e cada ambiente real que já tem lotes. É leitura do que foi gravado: não chama a Receita e não depende do ambiente ativo.
- **D6 · Procedência exibida pelo ambiente.** Lote de `demo` é sempre "Simulador (demonstração)" (código `SIMULADOR`), mesmo com `RECEITA_FEDERAL` gravado no lote; `homologacao` = "Receita Federal · Produção Restrita (QAS)"; `producao` = "Receita Federal · Produção". A tela recusa combinação incoerente (schema).
- **D7 · Simulador fora das empresas cadastradas.** A sincronização de demonstração recusa (422 `RAIZ_DE_EMPRESA_CADASTRADA`) a raiz de uma empresa cadastrada, exceto as raízes sintéticas declaradas no simulador. Registros antigos ficam como estão (apagar depende de autorização do usuário).
- **D8 · Ponto único de resolução.** API: `rfb_credenciais.active_environment()`; worker: `rfb.real_config()`. A configuração de ambiente e endpoints gravada no banco (fatia futura) substitui só esses dois corpos.

## Riscos aceitos

- A cota de abertura e o orçamento de token são contados por ambiente e credencial (`environment` + `credentialRef`); se a Receita contar o token por credencial sem distinguir ambiente, a troca de ambiente com o worker reiniciado poderia somar até 2 + 2 tokens na mesma hora. Troca de ambiente é rara e manual.
- O endpoint de token da Produção Restrita foi inferido do teste de conexão do usuário, não da documentação.
- Ambiente real legível por qualquer ADMIN antes da 06A (risco já aceito na 06D: um operador local).

## Consequências

- O modo real passa a consultar a Produção Restrita sem nenhuma ação extra; produção exige a variável explícita.
- Pendências: host do arquivo da Produção Restrita, conciliação QAS × SAP, configuração de ambiente e endpoints no banco, limpeza dos registros de demonstração gravados sob a raiz de uma empresa cadastrada (aguarda autorização).
