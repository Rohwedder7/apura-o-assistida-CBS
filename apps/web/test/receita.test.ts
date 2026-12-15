import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ambienteReal, classifyQuery, classifyTest, type Consulta, confirmationMatches, isActive, isNumericRoot, rootOf, situacaoLabel,
  statusSchema, validateCredential,
} from "../src/lib/receita.ts";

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
    aberturasPorDia: 4, tokensPorHora: 2 }).success);
  assert.equal(statusSchema.safeParse({ modoReal: true, ambiente: "qas", cofre: "OK", downloadHostConfigurado: false,
    aberturasPorDia: 4, tokensPorHora: 2 }).success, false);
  const promovida = { jobId: "j", feed: "DEBITOS", situacao: "CONCLUIDA", terminal: true, atualizadaEm: "2026-12-11T12:00:00Z",
    concluidaEm: null, tentativas: 1, ingestao: { estado: "PROMOVIDA", loteId: "l", proximaTentativaEm: null },
    aguardandoHost: false, downloadHost: null, prazoDownloadAte: null, erro: null, simulated: false };
  assert.match(classifyQuery(promovida, "homologacao").description, /Produção Restrita \(QAS\)/);
  assert.doesNotMatch(classifyQuery(promovida, "homologacao").description, /produção\)/);
});
