import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ambienteReal, classifyQuery, classifyTest, type Consulta, consultaSchema, trouxeRegistros, confirmationMatches, isActive, isNumericRoot, rootOf, situacaoLabel,
  statusSchema, validateCredential, configuracaoSchema, trocaSchema, historicoSchema, credentialSchema, validatePaths, rfbSeal,
  REAL_FEEDS, REAL_FEED_LABEL, feedLabel, showsSeal, sealGroupLabel, refusal, isVersionConflict, pendingText, waitingText, alteracaoLabel, historyDetail, SIGLA,
} from "../src/lib/receita.ts";
import { ApiError } from "../src/lib/api.ts";

const base: Consulta = {
  jobId: "00000000-0000-4000-8000-000000000001", feed: "DEBITOS", situacao: "SOLICITADA", terminal: false,
  atualizadaEm: "2026-12-11T12:00:00Z", concluidaEm: null, tentativas: 0,
  ingestao: { estado: "NAO_INICIADA", loteId: null, proximaTentativaEm: null }, aguardandoHost: false,
  downloadHost: null, prazoDownloadAte: null, erro: null, simulated: false,
};
const SRC = new URL("../src/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, SRC), "utf8");

test("raiz é texto: zero à esquerda preservado; só numérica de 8 dígitos vai à Receita", () => {
  assert.equal(rootOf("00123456000191"), "00123456");
  assert.equal(isNumericRoot("00123456"), true);
  assert.equal(isNumericRoot("12ABC345"), false);
  assert.equal(confirmationMatches(" 00123456 ", "00123456"), true);
  assert.equal(confirmationMatches("123456", "00123456"), false);
});

test("SPEC 06I: a consulta real oferece os quatro feeds, na ordem da API, com rótulo próprio; DARF fica fora", () => {
  assert.deepEqual([...REAL_FEEDS], ["DEBITOS", "CREDITOS", "PAGAMENTOS", "RECOLHIMENTOS"]);
  assert.deepEqual(REAL_FEEDS.map((feed) => REAL_FEED_LABEL[feed]), ["Débitos", "Créditos", "Pagamentos", "Recolhimentos"]);
  assert.ok(REAL_FEEDS.every((feed) => feedLabel(feed) === REAL_FEED_LABEL[feed]));
  assert.equal(feedLabel("DARF"), "DARF", "feed desconhecido aparece como veio");
});

test("validação local da credencial não ecoa o valor", () => {
  assert.deepEqual(validateCredential("", ""), { clientId: "Informe o client_id.", clientSecret: "Informe o client_secret." });
  const padded = validateCredential("com espaço", " segredo-sintetico ");
  assert.ok(padded.clientId && !padded.clientId.includes("com espaço"));
  assert.ok(padded.clientSecret && !padded.clientSecret.includes("segredo"));
  assert.deepEqual(validateCredential("cliente-sintetico", "segredo-sintetico"), { clientId: undefined, clientSecret: undefined });
});

test("estados da consulta: aguardando worker, cota, incerta, aguardando host, gravada, falha", () => {
  assert.equal(classifyQuery(base).label, "Aguardando worker");
  assert.equal(classifyQuery({ ...base, situacao: "COTA_ESGOTADA" }).label, "Cota esgotada");
  assert.equal(classifyQuery({ ...base, situacao: "ABERTURA_INCERTA", terminal: true }).phase, "incerta");
  const host = classifyQuery({ ...base, situacao: "CONCLUIDA", terminal: true, aguardandoHost: true, downloadHost: "objetos.example" });
  assert.equal(host.phase, "aguardando");
  assert.equal(classifyQuery({ ...base, situacao: "CONCLUIDA", terminal: true,
    ingestao: { estado: "PROMOVIDA", loteId: "l", proximaTentativaEm: null } }).phase, "sucesso");
  const failed = classifyQuery({ ...base, situacao: "ERRO", terminal: true,
    erro: { code: "CONFIRMACAO_EXPIRADA", message: "A confirmação venceu.", retryable: false } });
  assert.equal(failed.phase, "falha");
  assert.equal(failed.description, "A confirmação venceu.");
});

const promovida = (registros?: number | null, feed = "DEBITOS"): Consulta => ({ ...base, feed, situacao: "CONCLUIDA", terminal: true,
  ingestao: { estado: "PROMOVIDA", loteId: "l", proximaTentativaEm: null, registros } });

test("SPEC 06I: arquivo com 0 registros não promete dados em Relatórios nem afirma ausência ou valor zero", () => {
  for (const feed of REAL_FEEDS) {
    const vazia = classifyQuery(promovida(0, feed), "homologacao");
    assert.equal(vazia.label, "Arquivo sem registros");
    assert.match(vazia.description, /recebido sem registros/);
    assert.match(vazia.description, /a Receita não enviou eventos nesta consulta/);
    assert.match(vazia.description, /não significa ausência de débitos, créditos, pagamentos ou recolhimentos/);
    assert.match(vazia.description, /Produção Restrita \(QAS\)/);
    assert.doesNotMatch(vazia.description, /Relatórios|0,00|valor zero/);
    assert.equal(trouxeRegistros(promovida(0, feed)), false);
  }
});

test("SPEC 06I: a quantidade usa a unidade do feed (documento x linha de composição de DARF)", () => {
  assert.match(classifyQuery(promovida(1), "homologacao").description, /, com 1 registro\. Veja em Relatórios\.$/);
  assert.match(classifyQuery(promovida(1234, "CREDITOS"), "homologacao").description, /, com 1\.234 registros\./);
  assert.match(classifyQuery(promovida(1, "PAGAMENTOS"), "homologacao").description, /, com 1 linha de composição de DARF\./);
  assert.match(classifyQuery(promovida(3, "RECOLHIMENTOS"), "homologacao").description, /, com 3 linhas de composição de DARF\./);
  assert.equal(trouxeRegistros(promovida(3)), true);
});

test("SPEC 06I: quantidade ausente ou nula não vira 0 e mantém o texto anterior", () => {
  for (const registros of [undefined, null]) {
    const item = consultaSchema.parse(promovida(registros));
    const estado = classifyQuery(item, "homologacao");
    assert.equal(estado.label, "Arquivo gravado");
    assert.equal(estado.description, "Arquivo baixado e gravado no banco (Produção Restrita (QAS)). Veja em Relatórios.");
    assert.equal(trouxeRegistros(item), true);
  }
  assert.equal(consultaSchema.parse(promovida(0)).ingestao.registros, 0, "o contrato preserva o 0");
  assert.equal(trouxeRegistros(base), false, "sem arquivo gravado não há link");
  assert.match(read("pages/receita/index.tsx"), /\{trouxeRegistros\(item\) && ambiente && <Link/);
});

test("SOLICITADA com nova tentativa futura mostra o horário (Brasília); no passado volta a Aguardando worker", () => {
  const agora = new Date("2026-12-04T13:00:00Z");
  const espera = { ...base, ingestao: { estado: "NAO_INICIADA", loteId: null, proximaTentativaEm: "2026-12-04T13:40:00Z" } };
  const futura = classifyQuery(espera, "homologacao", agora);
  assert.equal(futura.phase, "andamento");
  assert.equal(futura.label, "Aguardando nova tentativa");
  assert.equal(futura.description, "Ainda não enviada à Receita. Nova tentativa às 10:40.");
  const vencida = classifyQuery(espera, "homologacao", new Date("2026-12-04T13:41:00Z"));
  assert.equal(vencida.label, "Aguardando worker");
  // Encerrada pelo limite de tokens: falha com a mensagem do servidor (com o horário para pedir de novo).
  const encerrada = classifyQuery({ ...base, situacao: "ERRO", terminal: true, erro: { code: "RFB_TOKEN_COTA_ENCERRADA",
    message: "O limite de 2 tokens por hora da Receita foi atingido e a consulta foi encerrada sem ser enviada.", retryable: false } });
  assert.equal(encerrada.phase, "falha");
});

test("polling só enquanto houver consulta em andamento ou aguardando host", () => {
  assert.equal(isActive([base]), true);
  assert.equal(isActive([{ ...base, situacao: "ERRO", terminal: true }]), false);
  assert.equal(isActive([{ ...base, situacao: "CONCLUIDA", terminal: true, aguardandoHost: true }]), true);
  assert.equal(isActive([{ ...base, situacao: "CONCLUIDA", terminal: true,
    ingestao: { estado: "PROMOVIDA", loteId: "l", proximaTentativaEm: null } }]), false);
});

test("teste de conexão mostra status HTTP e erro OAuth, nunca corpo", () => {
  const failed = classifyTest({ testeId: "t", estado: "FALHOU", codigo: "RFB_TOKEN_RECUSADO", mensagem: "A Receita recusou a credencial.",
    httpStatus: 401, erroOauth: "invalid_client", criadoEm: "2026-12-11T12:00:00Z", em: null });
  assert.match(failed.description, /HTTP 401 · erro invalid_client/);
  assert.equal(classifyTest({ testeId: "t", estado: "EXPIRADO", codigo: "CONFIRMACAO_EXPIRADA", mensagem: null, httpStatus: null,
    erroOauth: null, criadoEm: "2026-12-11T12:00:00Z", em: null }).label, "Confirmação expirada");
});

test("telas reais: só /api, sem ambiente nem referência no corpo, sem DemoBadge, sem hex", () => {
  const lib = read("lib/receita.ts");
  assert.doesNotMatch(lib, /environment|credentialRef/);
  assert.doesNotMatch(lib, /fetch\(|https?:\/\//);
  for (const page of ["pages/receita/index.tsx", "pages/settings/api-keys.tsx", "components/confirm-root-dialog.tsx"]) {
    const source = read(page);
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/, page);
    assert.doesNotMatch(source, /DemoBadge|somente valores sintéticos/, page);
    assert.doesNotMatch(source, /localStorage|sessionStorage/, page);
  }
  assert.match(read("components/confirm-root-dialog.tsx"), /showModal\(\)/);
  // SPEC 06E: o selo vem do ambiente ativo; a página não fixa "produção".
  assert.doesNotMatch(read("pages/receita/index.tsx"), /Produção · dados reais|Receita · produção|\(produção\)/);
  assert.doesNotMatch(read("pages/settings/api-keys.tsx"), /ambiente Produção|em produção|\(produção\)|servidor de produção/);
});

test("situação em pt-BR; estado desconhecido aparece como veio", () => {
  assert.equal(situacaoLabel("CONCLUIDA"), "Concluída");
  assert.equal(situacaoLabel("NOVO_ESTADO"), "NOVO_ESTADO");
});

test("achado do navegador: campos da credencial não sobrescrevem o id que liga o rótulo", () => {
  assert.doesNotMatch(read("pages/settings/api-keys.tsx"), /[{][.][.][.]props[}] id=/);
});

test("achado do navegador: foco inicial do diálogo vai ao campo da raiz depois do showModal", () => {
  const source = read("components/confirm-root-dialog.tsx");
  assert.match(source, /showModal\(\);\s*\n\s*\/\/[^\n]*\n\s*element\.querySelector<HTMLInputElement>\("input"\)\?\.focus\(\)/);
});


test("06E: rótulos do ambiente real; QAS nunca vira produção nem dados reais", () => {
  const qas = ambienteReal("homologacao");
  assert.equal(qas.nome, "Produção Restrita (QAS)");
  assert.doesNotMatch(`${qas.selo} ${qas.descricao}`, /dados reais|Produção ·/);
  assert.equal(ambienteReal("producao").selo, "Produção · dados reais");
  assert.equal(ambienteReal(null).nome, "Ambiente não definido");
  assert.ok(statusSchema.safeParse({ modoReal: true, ambiente: "homologacao", cofre: "OK", downloadHostConfigurado: false,
    aberturasPorDia: 4, tokensPorHora: 2, versaoConfiguracao: 3 }).success);
  assert.equal(statusSchema.safeParse({ modoReal: true, ambiente: "qas", cofre: "OK", downloadHostConfigurado: false,
    aberturasPorDia: 4, tokensPorHora: 2, versaoConfiguracao: 3 }).success, false);
  const promovida = { jobId: "j", feed: "DEBITOS", situacao: "CONCLUIDA", terminal: true, atualizadaEm: "2026-12-11T12:00:00Z",
    concluidaEm: null, tentativas: 1, ingestao: { estado: "PROMOVIDA", loteId: "l", proximaTentativaEm: null },
    aguardandoHost: false, downloadHost: null, prazoDownloadAte: null, erro: null, simulated: false };
  assert.match(classifyQuery(promovida, "homologacao").description, /Produção Restrita \(QAS\)/);
  assert.doesNotMatch(classifyQuery(promovida, "homologacao").description, /produção\)/);
});

// ---- SPEC 06F-2 · configuração da Receita na tela (dados sintéticos) ----

const enderecos = (sigla: "QAS" | "PRD", api: string) => ({
  sigla, caminhoApi: api, caminhoToken: "/token", urlApi: `https://api.receitafederal.gov.br${api}`,
  urlToken: "https://api.receitafederal.gov.br/token", hostsDownload: [] as string[], padrao: { caminhoApi: api, caminhoToken: "/token" },
  hostsObservados: [{ host: "objetos.exemplo.test", autorizado: false, autorizavel: true, aguardando: 2 }] as unknown[] | null,
});
const config = {
  versao: 4, ambiente: "homologacao", sigla: "QAS", alteradaEm: "2026-12-16T13:00:00Z",
  ambientes: { homologacao: enderecos("QAS", "/prr-apuracao-cbs/v2"), producao: { ...enderecos("PRD", "/apuracao-cbs/v2"), hostsObservados: null } },
  pendentes: { homologacao: 1, producao: 0 },
};

test("06F-2 schemas: configuração, troca, histórico e credencial por ambiente", () => {
  assert.ok(configuracaoSchema.safeParse(config).success);
  assert.ok(configuracaoSchema.safeParse({ ...config, pendentes: null, alteradaEm: null }).success);
  assert.equal(configuracaoSchema.safeParse({ ...config, ambiente: "demo" }).success, false);
  assert.equal(configuracaoSchema.safeParse({ ...config, sigla: "HML" }).success, false);
  assert.equal(configuracaoSchema.safeParse({ ...config, versao: 0 }).success, false);
  assert.equal(trocaSchema.safeParse(config).success, false, "escrita exige alterada");
  assert.ok(trocaSchema.safeParse({ ...config, alterada: true }).success);
  assert.ok(historicoSchema.safeParse({ itens: [{ versao: 2, alteradaEm: "2026-12-16T13:00:00Z", alteracao: "HOST_AUTORIZADO",
    ambiente: "homologacao", sujeitoAmbiente: "homologacao", sujeitoHost: "objetos.exemplo.test", autor: null }], proximo: 1 }).success);
  assert.equal(historicoSchema.safeParse({ itens: [{ versao: 2, alteradaEm: "x", alteracao: "OUTRA", ambiente: "homologacao",
    sujeitoAmbiente: null, sujeitoHost: null, autor: null }], proximo: null }).success, false);
  assert.ok(credentialSchema.safeParse({ ambiente: "producao", sigla: "PRD", situacao: "SEM", clientIdFinal: null, atualizadaEm: null }).success);
  assert.equal(credentialSchema.safeParse({ ambiente: "demo", sigla: "PRD", situacao: "SEM", clientIdFinal: null, atualizadaEm: null }).success, false);
  assert.deepEqual(SIGLA, { homologacao: "QAS", producao: "PRD" });
});

test("06F-2 caminhos: mesma regra do servidor; nada de host, URL, ponto-ponto, barra invertida ou consulta", () => {
  assert.deepEqual(validatePaths("homologacao", "/prr-apuracao-cbs/v3", "/oauth2/token"), {});
  assert.deepEqual(validatePaths("producao", "/apuracao-cbs/v12", "/token"), {});
  assert.ok(validatePaths("homologacao", "/apuracao-cbs/v2", "/token").caminhoApi, "caminho de PRD em QAS");
  assert.ok(validatePaths("producao", "/prr-apuracao-cbs/v2", "/token").caminhoApi);
  for (const bad of ["//evil.example/token", "https://evil.example/token", "/@evil/token", "/../token", "/%2f/token", "\\token", "/token?x=1", "/token#a", "/a/b/c/d/token", "/token\r\n", ""]) {
    assert.ok(validatePaths("homologacao", "/prr-apuracao-cbs/v2", bad).caminhoToken, bad);
  }
  assert.ok(validatePaths("homologacao", "", "/token").caminhoApi);
  assert.doesNotMatch(validatePaths("homologacao", "/x", "/y").caminhoApi ?? "", /\/x/, "a mensagem não ecoa o valor");
});

test("06F-2 selo: QAS info, PRD alerta, modo real desligado, indisponível neutro", () => {
  const status = { modoReal: true, ambiente: "homologacao" as const, cofre: "OK" as const, downloadHostConfigurado: false,
    aberturasPorDia: 2, tokensPorHora: 2, versaoConfiguracao: 4 };
  assert.deepEqual(rfbSeal(status, false), { tom: "info", icone: "qas", texto: "Receita: QAS", curto: "QAS" });
  assert.deepEqual(rfbSeal({ ...status, ambiente: "producao" }, false), { tom: "warning", icone: "prd", texto: "Receita: PRD", curto: "PRD" });
  assert.equal(rfbSeal({ ...status, modoReal: false }, false)?.texto, "Receita: QAS · modo real desligado");
  assert.deepEqual(rfbSeal(undefined, true), { tom: "neutral", icone: "indisponivel", texto: "Receita: indisponível", curto: "Indisp." });
  assert.equal(rfbSeal({ ...status, ambiente: null, modoReal: false }, false)?.icone, "indisponivel");
  assert.equal(rfbSeal(undefined, false), undefined, "carregando: nada é inventado");
  for (const path of ["/receita", "/relatorios", "/configuracoes/receita", "/configuracoes/chaves"]) {
    assert.equal(showsSeal(path, "ADMIN"), true, path);
    assert.equal(showsSeal(path, "OPERADOR"), false, path);
  }
  assert.equal(showsSeal("/conciliacoes", "ADMIN"), false);
  assert.equal(showsSeal("/configuracoes/empresas", "ADMIN"), false);
  assert.equal(sealGroupLabel("/relatorios"), "Ambiente ativo da integração");
  assert.equal(sealGroupLabel("/receita"), undefined);
});

test("06F-2 recusas: versão trocada, caminho, host, limite e indisponível têm texto próprio", () => {
  const err = (status: number, code: string) => new ApiError(status, "mensagem do servidor", {}, { code });
  for (const code of ["AMBIENTE_ALTERADO", "CONFIG_DESATUALIZADA", "CAMINHO_INVALIDO", "HOST_NAO_OBSERVADO", "LIMITE_HOSTS", "CONFIG_INDISPONIVEL"]) {
    assert.ok(refusal(err(409, code))?.title, code);
  }
  assert.equal(isVersionConflict(err(409, "AMBIENTE_ALTERADO")), true);
  assert.equal(isVersionConflict(err(409, "CONFIG_DESATUALIZADA")), true);
  assert.equal(isVersionConflict(err(409, "SEM_CREDENCIAL")), false);
  assert.equal(isVersionConflict(err(422, "CONFIG_DESATUALIZADA")), false);
});

test("06F-2 textos: pendentes, consultas aguardando, histórico", () => {
  assert.equal(pendingText(0, "QAS"), "Nenhum pedido pendente em QAS.");
  assert.equal(pendingText(1, "QAS"), "1 pedido pendente (consulta ou teste) continua em QAS.");
  assert.equal(pendingText(3, "PRD"), "3 pedidos pendentes (consultas ou testes) continuam em PRD.");
  assert.match(pendingText(null, "QAS"), /Não foi possível contar/);
  assert.equal(waitingText(0), undefined);
  assert.equal(waitingText(1), "1 consulta aguardando");
  assert.equal(waitingText(2), "2 consultas aguardando");
  assert.equal(alteracaoLabel("SEED"), "Configuração inicial");
  assert.equal(alteracaoLabel("AMBIENTE"), "Troca de ambiente");
  const item = { versao: 3, alteradaEm: "2026-12-16T13:00:00Z", alteracao: "HOST_REVOGADO" as const, ambiente: "homologacao" as const,
    sujeitoAmbiente: "producao" as const, sujeitoHost: "objetos.exemplo.test", autor: null };
  assert.equal(historyDetail(item), "PRD · objetos.exemplo.test");
  assert.equal(historyDetail({ ...item, alteracao: "AMBIENTE", sujeitoAmbiente: null, sujeitoHost: null }), "—");
});

test("06F-2 telas: versão enviada, credencial por ambiente, link para a conexão e sem a variável antiga", () => {
  const lib = read("lib/receita.ts");
  assert.match(lib, /credenciais\/\$\{ambiente\}/);
  assert.doesNotMatch(lib, /\/credencial[`"]/);
  assert.match(lib, /versaoConfiguracao/);
  const receita = read("pages/receita/index.tsx");
  assert.doesNotMatch(receita, /CBS_RFB_DOWNLOAD_HOSTS/);
  assert.match(receita, /to="\/configuracoes\/receita"/);
  const keys = read("pages/settings/api-keys.tsx");
  assert.ok(keys.includes("O mesmo client_id usa um único segredo em QAS e PRD; gravar aqui substitui o dos dois."));
  assert.doesNotMatch(keys, /id="credencial-form"|headingId="credencial-heading"/, "ids fixos repetiriam com dois painéis");
  const page = read("pages/settings/receita.tsx");
  for (const needed of ['autoComplete="off"', "spellCheck={false}", 'translate="no"', "beforeunload", "Recarregar configuração",
    "Restaurar padrão", 'variant="destructive"', 'role="region"', "Nenhum host observado. Ele aparece quando a Receita concluir uma consulta neste ambiente."]) {
    assert.ok(page.includes(needed), `receita.tsx sem ${needed}`);
  }
  assert.doesNotMatch(page, /Página \$\{|Página X de Y|de \$\{total/);
  for (const file of ["pages/settings/receita.tsx", "components/shell/rfb-badge.tsx"]) {
    const source = read(file);
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/, file);
    assert.doesNotMatch(source, /localStorage|sessionStorage|https?:\/\//, file);
  }
});

test("06F-2 diálogo genérico: ConfirmRootDialog é invólucro de ConfirmTypedDialog", () => {
  const source = read("components/confirm-root-dialog.tsx");
  assert.match(source, /export function ConfirmTypedDialog/);
  assert.match(source, /export function ConfirmRootDialog[\s\S]*<ConfirmTypedDialog/);
});
