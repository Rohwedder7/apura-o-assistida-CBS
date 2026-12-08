// SPEC 04A-2a · contrato das rotas internas do run de conciliação, sem banco (Prisma intocável), e a coerência
// mecânica do run (coherentRun). O corpo-base é o vetor A–E gerado pela FastAPI (fixtures/reconciliation-run-ae.json;
// test_conciliacao_rotas.py confere que ele é o comando atual). Somente dados sintéticos.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, test } from "node:test";
import { coherentRun, runBody } from "../dist/reconciliation.js";
import { AUTH, FIXTURES_DIR, server, untouchablePrisma } from "./helpers.mjs";

const VECTOR = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "reconciliation-run-ae.json"), "utf8"));
const RUN = "00000000-0000-4000-8000-0000000000f1";
const base = "/internal/v1/reconciliation-runs";
const scope = "environment=demo&baseCnpj=00123456";

let current;

afterEach(() => {
  const touched = current?.state.touched ?? [];
  current = undefined;
  assert.deepEqual(touched, [], "Prisma foi acessado em teste de validação");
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

const body = () => structuredClone(VECTOR);
const post = (payload) => inject({ method: "POST", url: base, payload });

function assertInvalid(response) {
  assert.equal(response.statusCode, 400, response.body);
  assert.equal(response.json().code, "INVALID");
  assert.match(response.json().correlationId, /^[A-Za-z0-9._:-]{1,64}$/);
}

describe("vetor A–E", () => {
  test("é coerente e tem 5 resultados ordinais 1..5", () => {
    assert.equal(coherentRun(body()), true);
    assert.deepEqual(VECTOR.findings.map((item) => item.ordinal), [1, 2, 3, 4, 5]);
    assert.equal(VECTOR.contagens.grupos, 5);
    assert.equal(VECTOR.ponte.ponteCalculada, "-14.90");
  });
});

describe("coerência mecânica (sem recalcular status nem hash)", () => {
  const cases = {
    "findingCount maior que os resultados": (b) => { b.findingCount = 6; b.contagens.grupos = 6; },
    "findingCount menor que os resultados": (b) => { b.findingCount = 4; },
    "contagens.grupos divergente": (b) => { b.contagens.grupos = 4; },
    "porStatus não soma n": (b) => { b.contagens.porStatus.CONCILIADO += 1; },
    "ordinais com lacuna": (b) => { b.findings[2].ordinal = 4; b.findings[3].ordinal = 5; b.findings[4].ordinal = 6; },
    "ordinais fora de ordem": (b) => { b.findings[0].ordinal = 2; b.findings[1].ordinal = 1; },
    "ordinal repetido": (b) => { b.findings[1].ordinal = 1; },
    "resultado em outro PA": (b) => { b.findings[0].pa = "2027-02"; },
    "delta sem um dos lados": (b) => { b.findings[3].delta = "-50.00"; },
    "mais grupos que itens": (b) => { b.itemCounts = { rfb: 2, sap: 2 }; },
    "agregação desconhecida": (b) => { b.agregacao = { DEBITO_APURADO: "SOMA_TUDO" }; },
    "agregação com métrica inválida": (b) => { b.agregacao = { "debito apurado": "N1_ITENS_DISTINTOS" }; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    test(`${name} = false`, () => {
      const b = body();
      mutate(b);
      assert.equal(coherentRun(b), false);
    });
  }
  test("status e valores trocados continuam coerentes: o TS não reclassifica", () => {
    const b = body();
    b.findings[1].status = "CONCILIADO";
    b.resultHash = "f".repeat(64);
    assert.equal(coherentRun(b), true);
  });
});

describe("POST /internal/v1/reconciliation-runs recusa sem tocar o banco", () => {
  const cases = {
    "campo extra no topo": (b) => { b.extra = 1; },
    "campo extra no resultado": (b) => { b.findings[0].sinal = "+"; },
    "campo extra na composição": (b) => { b.findings[0].composicao.sap[0].linha = 1; },
    "campo extra na ponte": (b) => { b.ponte.extra = "0.00"; },
    "ambiente homologacao": (b) => { b.environment = "homologacao"; },
    "evidência não sintética": (b) => { b.evidenceKind = "REAL"; },
    "cobertura real": (b) => { b.coverageOrigin = "REAL"; },
    "hash maiúsculo": (b) => { b.resultHash = b.resultHash.toUpperCase(); },
    "hash com 63 caracteres": (b) => { b.runKeySha256 = b.runKeySha256.slice(1); },
    "hash ausente": (b) => { delete b.inputSha256; },
    "status fora do enum": (b) => { b.findings[0].status = "OK"; },
    "valor numérico": (b) => { b.findings[0].sap = 100; },
    "valor com três casas": (b) => { b.findings[0].sap = "100.000"; },
    "valor com vírgula": (b) => { b.findings[0].sap = "100,00"; },
    "chave numérica": (b) => { b.findings[0].chave = 35270100123456000100550010000000011000000010; },
    "chave curta": (b) => { b.findings[0].chave = "123"; },
    "CNPJ numérico": (b) => { b.baseCnpj = 123456; },
    "corte sem fuso": (b) => { b.corte = "2027-02-10T12:00:00"; },
    "tolerância negativa": (b) => { b.tolerancia = "-0.10"; },
    "findingCount incoerente": (b) => { b.findingCount = 4; },
    "contagens.grupos incoerente": (b) => { b.contagens.grupos = 6; },
    "ordinais com lacuna": (b) => { b.findings[4].ordinal = 7; },
    "porStatus sem um status": (b) => { delete b.contagens.porStatus.SO_SAP; },
    "lado observado inválido": (b) => { b.findings[0].ladoObservado = "AMBOS"; },
    "itemId inválido": (b) => { b.findings[0].composicao.sap[0].itemId = "a b"; },
    "fecha como texto": (b) => { b.ponte.fecha = "true"; },
    "mais de 10000 resultados": (b) => {
      b.findings = Array.from({ length: 10001 }, (_, index) => ({ ...b.findings[0], ordinal: index + 1 }));
      b.findingCount = 10001;
    },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    test(name, async () => {
      const b = body();
      mutate(b);
      assertInvalid(await post(b));
    });
  }

  test("corpo acima de 16 MiB = 413 TOO_LARGE", async () => {
    const b = body();
    b.padding = "x".repeat(16 * 1024 * 1024);
    const response = await post(b);
    assert.equal(response.statusCode, 413);
    assert.equal(response.json().code, "TOO_LARGE");
  });

  test("sem token = 401", async () => {
    const response = await inject({ method: "POST", url: base, payload: body(), headers: {} });
    assert.equal(response.statusCode, 401);
  });
});

describe("GET valida escopo e paginação sem tocar o banco", () => {
  const urls = {
    "id inválido": `${base}/nao-e-uuid?${scope}`,
    "sem escopo": `${base}/${RUN}`,
    "ambiente fora de demo": `${base}/${RUN}?environment=producao&baseCnpj=00123456`,
    "CNPJ minúsculo": `${base}/${RUN}?environment=demo&baseCnpj=abc12345`,
    "query extra": `${base}/${RUN}?${scope}&x=1`,
    "afterOrdinal negativo": `${base}/${RUN}/findings?${scope}&afterOrdinal=-1`,
    "afterOrdinal acima do máximo": `${base}/${RUN}/findings?${scope}&afterOrdinal=10001`,
    "limit zero": `${base}/${RUN}/findings?${scope}&limit=0`,
    "limit acima de 500": `${base}/${RUN}/findings?${scope}&limit=501`,
    "offset não existe": `${base}/${RUN}/findings?${scope}&offset=10`,
  };
  for (const [name, url] of Object.entries(urls)) {
    test(name, async () => assertInvalid(await inject({ method: "GET", url })));
  }
});

// SPEC 04A-2b · detalhe de um resultado pelo id público (UUID), sempre no escopo do run.
describe("GET /internal/v1/reconciliation-findings/:id valida sem tocar o banco", () => {
  const detail = "/internal/v1/reconciliation-findings";
  const urls = {
    "id inválido": `${detail}/nao-e-uuid?${scope}`,
    "sem escopo": `${detail}/${RUN}`,
    "sem baseCnpj": `${detail}/${RUN}?environment=demo`,
    "ambiente fora de demo": `${detail}/${RUN}?environment=producao&baseCnpj=00123456`,
    "CNPJ minúsculo": `${detail}/${RUN}?environment=demo&baseCnpj=abc12345`,
    "query extra": `${detail}/${RUN}?${scope}&x=1`,
    "paginação não se aplica": `${detail}/${RUN}?${scope}&limit=1`,
  };
  for (const [name, url] of Object.entries(urls)) {
    test(name, async () => assertInvalid(await inject({ method: "GET", url })));
  }

  test("sem token = 401", async () => {
    const response = await inject({ method: "GET", url: `${detail}/${RUN}?${scope}`, headers: {} });
    assert.equal(response.statusCode, 401);
  });

  test("só leitura: POST, PUT e DELETE não existem", async () => {
    for (const method of ["POST", "PUT", "DELETE"]) {
      const response = await inject({ method, url: `${detail}/${RUN}?${scope}`, payload: {} });
      assert.ok([404, 405].includes(response.statusCode), `${method} ${response.statusCode}`);
    }
  });
});

test("schema exige todos os campos do run e de cada resultado", () => {
  assert.equal(runBody.additionalProperties, false);
  assert.ok(runBody.required.includes("resultHash") && runBody.required.includes("findingCount"));
  assert.equal(runBody.properties.findings.items.additionalProperties, false);
});
