// SPEC 03A · contrato das rotas internas do rascunho SAP, sem banco (Prisma intocável). Somente dados sintéticos.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import {
  AUTH, sapDraftBody, sapIssue, sapNfeDraftBody, sapNfeOptions, sapNfeRow, sapOptions, sapRow, server, sha, untouchablePrisma,
} from "./helpers.mjs";

let current;

afterEach(() => {
  assert.deepEqual(current?.state.touched ?? [], [], "Prisma foi acessado em teste de validação");
});

async function inject(options) {
  current = untouchablePrisma();
  const app = server(current.prisma);
  try {
    return await app.inject({ headers: AUTH, ...options });
  } finally {
    await app.close();
  }
}

const DRAFT = "00000000-0000-4000-8000-00000000d001";
const scope = "environment=demo&baseCnpj=00123456";
const lease = { environment: "demo", baseCnpj: "00123456", leaseOwner: "sap-worker-1", version: 1 };
const create = (payload) => inject({ method: "POST", url: "/internal/v1/sap-drafts", payload });
const append = (kind, payload) => inject({ method: "POST", url: `/internal/v1/sap-drafts/${DRAFT}/${kind}`, payload });
const finalize = (payload) => inject({ method: "POST", url: `/internal/v1/sap-drafts/${DRAFT}/finalize`, payload });
const finalBody = (overrides = {}) => ({
  ...lease, rowCount: 1, issueCount: 0, ignored: { LINHA_VAZIA: 1 }, stagingSha256: sha("staging"), ...overrides,
});

function assertInvalid(response) {
  assert.equal(response.statusCode, 400, response.body);
  assert.equal(response.json().code, "INVALID");
  assert.match(response.json().correlationId, /^[A-Za-z0-9._:-]{1,64}$/);
}

function without(object, key) {
  const { [key]: _removed, ...rest } = object;
  return rest;
}

describe("POST /internal/v1/sap-drafts (criação)", () => {
  test("todas as rotas exigem token, sem tocar no banco", async () => {
    for (const [method, url, payload] of [
      ["POST", "/internal/v1/sap-drafts", sapDraftBody()],
      ["GET", `/internal/v1/sap-drafts/${DRAFT}?${scope}`],
      ["GET", `/internal/v1/sap-drafts/${DRAFT}/rows?${scope}`],
      ["GET", `/internal/v1/sap-drafts/${DRAFT}/issues?${scope}`],
      ["POST", `/internal/v1/sap-drafts/${DRAFT}/rows`, { ...lease, items: [sapRow(1)] }],
      ["POST", `/internal/v1/sap-drafts/${DRAFT}/issues`, { ...lease, items: [sapIssue(1)] }],
      ["POST", `/internal/v1/sap-drafts/${DRAFT}/finalize`, finalBody()],
    ]) {
      const response = await inject({ method, url, payload, headers: {} });
      assert.equal(response.statusCode, 401, `${method} ${url}`);
    }
  });

  for (const [name, body] of [
    ["ambiente desconhecido", sapDraftBody({ environment: "teste" })],
    ["raiz minúscula", sapDraftBody({ baseCnpj: "abc12345" })],
    ["layout fora do formato", sapDraftBody({ layoutVersion: "sap sint" })],
    ["hash maiúsculo", sapDraftBody({ rawSha256: sha("x").toUpperCase() })],
    ["formato desconhecido", sapDraftBody({ format: "XLS" })],
    ["rawRef de outro escopo", sapDraftBody({ rawRef: `sap/demo/00999999/${sha("sap-bruto")}.csv` })],
    ["rawRef com extensão de outro formato", sapDraftBody({ rawRef: `sap/demo/00123456/${sha("sap-bruto")}.xlsx` })],
    ["rawRef do bruto RFB", sapDraftBody({ rawRef: `demo/00123456/RFB_DEBITOS/${sha("sap-bruto")}.json` })],
    ["bruto vazio", sapDraftBody({ rawBytes: 0 })],
    ["bruto acima de 25 MiB", sapDraftBody({ rawBytes: 25 * 1024 * 1024 + 1 })],
    ["rawBytes como texto", sapDraftBody({ rawBytes: "512" })],
    ["campo extra", { ...sapDraftBody(), promote: true }],
    ["sem opções", without(sapDraftBody(), "options")],
    ["opções com campo extra", sapDraftBody({ options: { ...sapOptions(), arredondar: true } })],
    ["opções de outro formato", sapDraftBody({ options: sapOptions({ formato: "XLSX" }) })],
    ["CSV sem separador", sapDraftBody({ options: without(sapOptions(), "separador") })],
    ["CSV com aba", sapDraftBody({ options: sapOptions({ aba: "Saidas" }) })],
    ["XLSX sem aba", sapDraftBody({ format: "XLSX", options: without(sapOptions({ formato: "XLSX" }), "separador") })],
    ["linha de cabeçalho como texto", sapDraftBody({ options: sapOptions({ linhaCabecalho: "1" }) })],
    ["linha de cabeçalho acima de 50", sapDraftBody({ options: sapOptions({ linhaCabecalho: 51 }) })],
    ["mapeamento incompleto", sapDraftBody({ options: sapOptions({ mapeamento: { cnpj_base: "a", competencia: "b", valor: "c" } }) })],
    ["rótulo com controle", sapDraftBody({ options: sapOptions({ mapeamento: {
      cnpj_base: "a\u0001", competencia: "b", chave_documento: "c", valor: "d" } }) })],
    ["sap-nfe-1 sem código da empresa", sapNfeDraftBody({ options: without(sapNfeOptions(), "codigoEmpresa") })],
    ["sap-nfe-1 com código minúsculo", sapNfeDraftBody({ options: sapNfeOptions({ codigoEmpresa: "ab01" }) })],
    ["sap-nfe-1 com mapeamento", sapNfeDraftBody({ options: sapNfeOptions({ mapeamento: sapOptions().mapeamento }) })],
    ["sap-nfe-1 em outra aba", sapNfeDraftBody({ options: sapNfeOptions({ aba: "Plan1" }) })],
    ["sap-nfe-1 em CSV", sapNfeDraftBody({ format: "CSV", options: without(sapNfeOptions({ formato: "CSV", separador: ";" }), "aba") })],
    ["sap-sint-1 sem mapeamento", sapDraftBody({ options: without(sapOptions(), "mapeamento") })],
    ["sap-sint-1 com código da empresa", sapDraftBody({ options: sapOptions({ codigoEmpresa: "0001" }) })],
    ["correlationId inválido", sapDraftBody({ correlationId: "com espaço" })],
  ]) {
    test(`${name} é 400 INVALID`, async () => assertInvalid(await create(body)));
  }
});

describe("linhas, inconsistências e finalização exigem lease e formato estrito", () => {
  for (const [name, body] of [
    ["sem lease", { environment: "demo", baseCnpj: "00123456", items: [sapRow(1)] }],
    ["sem itens", { ...lease }],
    ["lista vazia", { ...lease, items: [] }],
    ["mais de 500 linhas", { ...lease, items: Array.from({ length: 501 }, (_v, i) => sapRow(i + 1)) }],
    ["ordinal repetido", { ...lease, items: [sapRow(1), sapRow(1)] }],
    ["ordinal acima de 100 mil", { ...lease, items: [sapRow(100001)] }],
    ["situação desconhecida", { ...lease, items: [sapRow(1, { status: "APROVADA" })] }],
    ["valor numérico", { ...lease, items: [sapRow(1, { amount: 1.5 })] }],
    ["valor com 3 casas", { ...lease, items: [sapRow(1, { amount: "1.505" })] }],
    ["valor sem casas", { ...lease, items: [sapRow(1, { amount: "1" })] }],
    ["chave curta", { ...lease, items: [sapRow(1, { documentKey: "123" })] }],
    ["competência inválida", { ...lease, items: [sapRow(1, { pa: "2027-13" })] }],
    ["original com campo extra", { ...lease, items: [sapRow(1, { original: { outro: "x" } })] }],
    ["original longo", { ...lease, items: [sapRow(1, { original: { valor: "9".repeat(257) } })] }],
    ["apta sem campos normalizados", { ...lease, items: [sapRow(1, { amount: null })] }],
    ["operação desconhecida", { ...lease, items: [sapNfeRow(1, { operacao: "VENDA" })] }],
    ["CFOP iniciado por 4", { ...lease, items: [sapNfeRow(1, { cfop: "4102" })] }],
    ["código com 3 caracteres", { ...lease, items: [sapNfeRow(1, { empresaCodigo: "001" })] }],
    ["número com 10 dígitos", { ...lease, items: [sapNfeRow(1, { numeroNf: "1234567890" })] }],
    ["valor total negativo", { ...lease, items: [sapNfeRow(1, { valorTotal: "-1.00" })] }],
    ["nota sem um dos campos", { ...lease, items: [without(sapNfeRow(1), "cfop")] }],
    ["entrada como débito", { ...lease, items: [sapNfeRow(1, { operacao: "ENTRADA", cfop: "1102" })] }],
    ["métrica de entrada sem operação", { ...lease, items: [sapRow(1, { metric: "CBS_ENTRADA_INFORMADA" })] }],
    ["apta negativa", { ...lease, items: [sapRow(1, { amount: "-1.00" })] }],
  ]) {
    test(`linhas: ${name} é 400 INVALID`, async () => assertInvalid(await append("rows", body)));
  }

  for (const [name, body] of [
    ["código minúsculo", { ...lease, items: [sapIssue(1, { code: "sinal" })] }],
    ["severidade desconhecida", { ...lease, items: [sapIssue(1, { severity: "AVISO" })] }],
    ["campo desconhecido", { ...lease, items: [sapIssue(1, { field: "outro" })] }],
    ["coluna com texto livre", { ...lease, items: [sapIssue(1, { column: "valor da célula" })] }],
    ["valor da célula na inconsistência", { ...lease, items: [{ ...sapIssue(1), value: "123" }] }],
    ["ordinal acima do teto", { ...lease, items: [sapIssue(10002)] }],
  ]) {
    test(`inconsistências: ${name} é 400 INVALID`, async () => assertInvalid(await append("issues", body)));
  }

  for (const [name, body] of [
    ["sem stagingSha256", without(finalBody(), "stagingSha256")],
    ["contagem negativa", finalBody({ rowCount: -1 })],
    ["contagem como texto", finalBody({ rowCount: "1" })],
    ["ignoradas com motivo minúsculo", finalBody({ ignored: { linha: 1 } })],
    ["ignoradas com contagem fracionária", finalBody({ ignored: { LINHA_VAZIA: 1.5 } })],
    ["estado escolhido pelo worker", finalBody({ state: "VALIDADO" })],
  ]) {
    test(`finalização: ${name} é 400 INVALID`, async () => assertInvalid(await finalize(body)));
  }

  test("consultas exigem escopo e paginação válida", async () => {
    for (const url of [
      `/internal/v1/sap-drafts/${DRAFT}`,
      `/internal/v1/sap-drafts/${DRAFT}?environment=demo`,
      `/internal/v1/sap-drafts/nao-uuid?${scope}`,
      `/internal/v1/sap-drafts/${DRAFT}/rows?${scope}&limit=0`,
      `/internal/v1/sap-drafts/${DRAFT}/rows?${scope}&limit=501`,
      `/internal/v1/sap-drafts/${DRAFT}/issues?${scope}&afterOrdinal=-1`,
    ]) {
      assertInvalid(await inject({ method: "GET", url }));
    }
  });
});
