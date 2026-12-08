// Contrato de entrada das rotas de job (SPEC 01B) sem banco: o Prisma stub falha se for tocado.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { AUTH, batchBody, jobBody, leaseBody, server, untouchablePrisma } from "./helpers.mjs";

const JOB_ID = "00000000-0000-4000-8000-0000000000bb";
const MARKER = "MARCADOR-SINTETICO-01B";
const CORRELATION = /^[A-Za-z0-9._:-]{1,64}$/;
let current;

function setup() {
  current = untouchablePrisma();
  return server(current.prisma);
}

afterEach(() => {
  assert.deepEqual(current?.state.touched ?? [], [], "Prisma foi acessado em teste de validação");
  current = undefined;
});

async function call(method, url, payload, headers = AUTH) {
  const app = setup();
  const response = await app.inject({ method, url, headers, payload });
  await app.close();
  return response;
}

const post = (url, payload, headers) => call("POST", url, payload, headers);

function assertJobError(response, status, code) {
  assert.equal(response.statusCode, status, response.body);
  const body = response.json();
  assert.deepEqual(Object.keys(body).sort(), ["code", "correlationId"]);
  assert.equal(body.code, code);
  assert.match(body.correlationId, CORRELATION);
  assert.ok(!response.body.includes(MARKER), "resposta ecoou a entrada");
}

const invalid = (response) => assertJobError(response, 400, "INVALID");

describe("POST /internal/v1/jobs (enqueue)", () => {
  test("payload com número fracionário é rejeitado (sem coerção e sem eco)", async () => {
    invalid(await post("/internal/v1/jobs", jobBody({ payload: { [MARKER]: 1.5 } })));
    invalid(await post("/internal/v1/jobs", jobBody({ payload: { lista: [1, 2.25] } })));
  });

  test("payload com inteiro fora da faixa segura é rejeitado", async () => {
    invalid(await post("/internal/v1/jobs", jobBody({ payload: { n: 2 ** 53 } })));
  });

  test("payload precisa ser objeto", async () => {
    for (const payload of [[1], "x", 1, null, true]) invalid(await post("/internal/v1/jobs", jobBody({ payload })));
  });

  test("kind, escopo e identificadores inválidos", async () => {
    for (const override of [
      { kind: "OUTRO" }, { kind: "sync_feed" }, { kind: 1 }, { environment: "local" }, { baseCnpj: "0012345" },
      { baseCnpj: 123456 }, { syncRequestId: "nao-uuid" }, { correlationId: "com espaço" },
      { correlationId: "x".repeat(65) },
    ]) {
      invalid(await post("/internal/v1/jobs", jobBody(override)));
    }
  });

  test("idempotencyKey vazia, longa, com espaço ou ausente", async () => {
    for (const idempotencyKey of ["", "x".repeat(129), "com espaço", 123]) {
      invalid(await post("/internal/v1/jobs", jobBody({ idempotencyKey })));
    }
    const { idempotencyKey: _omit, ...body } = jobBody();
    invalid(await post("/internal/v1/jobs", body));
  });

  test("propriedade extra no corpo é rejeitada; dentro do payload é livre", async () => {
    invalid(await post("/internal/v1/jobs", jobBody({ extra: 1 })));
    // Payload aceita objeto livre: este caso chega ao banco, então só conferimos que o schema não o barra.
    const app = server({
      $transaction: async () => { throw Object.assign(new Error("parar"), { code: "STOP" }); },
    });
    current = undefined;
    const response = await app.inject({
      method: "POST", url: "/internal/v1/jobs", headers: AUTH,
      payload: jobBody({ payload: { qualquer: { coisa: ["a", 1, true, null] } } }),
    });
    await app.close();
    assert.equal(response.statusCode, 500);
  });

  test("payload canônico acima de 64 KB = 413 sem eco", async () => {
    const response = await post("/internal/v1/jobs", jobBody({ payload: { pad: `${MARKER}${"x".repeat(65 * 1024)}` } }));
    assertJobError(response, 413, "TOO_LARGE");
  });

  test("corpo muito acima do limite da rota = 413", async () => {
    const response = await post("/internal/v1/jobs", jobBody({ payload: { pad: "x".repeat(200 * 1024) } }));
    assertJobError(response, 413, "TOO_LARGE");
  });

  test("correlationId do cabeçalho válido é devolvido; inválido é substituído", async () => {
    const echoed = await post("/internal/v1/jobs", jobBody({ kind: "OUTRO" }), { ...AUTH, "x-correlation-id": "corr-sintetico-1" });
    invalid(echoed);
    assert.equal(echoed.json().correlationId, "corr-sintetico-1");
    const replaced = await post("/internal/v1/jobs", jobBody({ kind: "OUTRO" }), { ...AUTH, "x-correlation-id": `${MARKER} x` });
    invalid(replaced);
    assert.notEqual(replaced.json().correlationId, `${MARKER} x`);
  });
});

describe("GET /internal/v1/jobs/:id exige escopo", () => {
  for (const url of [
    `/internal/v1/jobs/${JOB_ID}`,
    `/internal/v1/jobs/${JOB_ID}?environment=demo`,
    `/internal/v1/jobs/${JOB_ID}?baseCnpj=00123456`,
    `/internal/v1/jobs/nao-uuid?environment=demo&baseCnpj=00123456`,
  ]) {
    test(`GET ${url} → 400`, async () => invalid(await call("GET", url)));
  }
});

describe("POST /internal/v1/jobs/claim", () => {
  const claimBody = (overrides = {}) => ({ workerId: "worker-sintetico-1", kinds: ["SYNC_FEED"], ...overrides });

  test("leaseSeconds fora de 1..900 ou em texto", async () => {
    for (const leaseSeconds of [0, 901, -1, 1.5, "60"]) invalid(await post("/internal/v1/jobs/claim", claimBody({ leaseSeconds })));
  });

  test("workerId ausente ou inválido; kinds vazio, inválido ou repetido", async () => {
    invalid(await post("/internal/v1/jobs/claim", { kinds: ["SYNC_FEED"] }));
    for (const override of [
      { workerId: "" }, { workerId: "a b" }, { workerId: "x".repeat(65) }, { kinds: [] }, { kinds: ["OUTRO"] },
      { kinds: "SYNC_FEED" }, { kinds: ["SYNC_FEED", "SYNC_FEED"] }, { environment: "local" }, { baseCnpj: "1" },
      { extra: true },
    ]) {
      invalid(await post("/internal/v1/jobs/claim", claimBody(override)));
    }
  });
});

describe("operações com lease", () => {
  for (const operation of ["heartbeat", "checkpoint", "complete", "fail"]) {
    const extra = operation === "checkpoint" ? { step: "STAGED" }
      : operation === "fail" ? { errorCode: "FALHA_SINTETICA", retryable: true } : {};
    test(`${operation}: leaseOwner ausente, versão inválida, extra e id inválido`, async () => {
      const url = `/internal/v1/jobs/${JOB_ID}/${operation}`;
      const { leaseOwner: _omit, ...withoutOwner } = leaseBody(extra);
      invalid(await post(url, withoutOwner));
      for (const override of [{ version: "1" }, { version: -1 }, { version: 1.5 }, { leaseOwner: "" }, { extra: 1 }]) {
        invalid(await post(url, leaseBody({ ...extra, ...override })));
      }
      invalid(await post(`/internal/v1/jobs/nao-uuid/${operation}`, leaseBody(extra)));
    });
  }

  test("heartbeat: leaseSeconds fora de 1..900", async () => {
    for (const leaseSeconds of [0, 901]) {
      invalid(await post(`/internal/v1/jobs/${JOB_ID}/heartbeat`, leaseBody({ leaseSeconds })));
    }
  });

  test("checkpoint: step, stagingSha256 e checkpoint inválidos", async () => {
    const url = `/internal/v1/jobs/${JOB_ID}/checkpoint`;
    invalid(await post(url, leaseBody()));
    for (const override of [
      { step: "staged" }, { step: "" }, { step: "X".repeat(33) }, { stagingSha256: "AB".repeat(32) },
      { stagingSha256: "ab" }, { checkpoint: [1] }, { checkpoint: { [MARKER]: 0.5 } },
    ]) {
      invalid(await post(url, leaseBody({ step: "STAGED", ...override })));
    }
  });

  test("complete: result precisa ser objeto canônico", async () => {
    for (const result of [[1], "x", { valor: 1.25 }]) {
      invalid(await post(`/internal/v1/jobs/${JOB_ID}/complete`, leaseBody({ result })));
    }
  });

  test("fail: errorCode sem texto livre e retryable booleano", async () => {
    const url = `/internal/v1/jobs/${JOB_ID}/fail`;
    for (const override of [
      { errorCode: "falha" }, { errorCode: `${MARKER} com texto` }, { errorCode: "X".repeat(65) }, { errorCode: "" },
      { retryable: "true" }, { retryable: 1 },
    ]) {
      invalid(await post(url, leaseBody({ errorCode: "FALHA_SINTETICA", retryable: false, ...override })));
    }
    invalid(await post(url, leaseBody({ errorCode: "FALHA_SINTETICA" })));
  });
});

describe("POST /internal/v1/source-batches com lease opcional", () => {
  const lease = { jobId: JOB_ID, owner: "worker-sintetico-1", version: 1 };
  for (const [name, value] of [
    ["campo extra", { ...lease, extra: 1 }], ["owner ausente", { jobId: JOB_ID, version: 1 }],
    ["versão em texto", { ...lease, version: "1" }], ["jobId inválido", { ...lease, jobId: "x" }],
    ["owner vazio", { ...lease, owner: "" }], ["lease não objeto", "x"],
  ]) {
    test(`${name} → 400 {code: INVALID}`, async () => {
      const response = await post("/internal/v1/source-batches", batchBody({ lease: value }));
      assert.equal(response.statusCode, 400, response.body);
      assert.deepEqual(response.json(), { code: "INVALID" });
    });
  }
});

describe("rotas de job exigem token", () => {
  for (const [method, url, payload] of [
    ["POST", "/internal/v1/jobs", jobBody()],
    ["GET", `/internal/v1/jobs/${JOB_ID}?environment=demo&baseCnpj=00123456`],
    ["POST", "/internal/v1/jobs/claim", { workerId: "w", kinds: ["SYNC_FEED"] }],
    ["POST", `/internal/v1/jobs/${JOB_ID}/heartbeat`, leaseBody()],
    ["POST", `/internal/v1/jobs/${JOB_ID}/checkpoint`, leaseBody({ step: "STAGED" })],
    ["POST", `/internal/v1/jobs/${JOB_ID}/complete`, leaseBody()],
    ["POST", `/internal/v1/jobs/${JOB_ID}/fail`, leaseBody({ errorCode: "X", retryable: false })],
  ]) {
    test(`${method} ${url} sem token → 401`, async () => {
      const response = await call(method, url, payload, {});
      assert.equal(response.statusCode, 401);
      assert.deepEqual(response.json(), { code: "UNAUTHORIZED" });
    });
  }
});

describe("erro interno: resposta e log saneados", () => {
  test("falha inesperada do banco = 500 {code, correlationId}; log sem mensagem nem payload", async () => {
    const lines = [];
    const original = process.stderr.write;
    process.stderr.write = (chunk, ...rest) => {
      lines.push(String(chunk));
      return typeof rest.at(-1) === "function" ? (rest.at(-1)(), true) : true;
    };
    const app = server({
      $transaction: async () => { throw Object.assign(new Error(`falha com ${MARKER}`), { code: "P1001" }); },
    });
    let response;
    try {
      response = await app.inject({
        method: "POST", url: "/internal/v1/jobs", headers: { ...AUTH, "x-correlation-id": "corr-sintetico-500" },
        payload: jobBody({ payload: { segredo: MARKER } }),
      });
    } finally {
      process.stderr.write = original;
      await app.close();
    }
    assertJobError(response, 500, "INTERNAL");
    assert.equal(response.json().correlationId, "corr-sintetico-500");
    const log = lines.join("");
    assert.ok(!log.includes(MARKER), "log contém mensagem ou payload");
    const entry = JSON.parse(log.trim().split("\n").at(-1));
    assert.deepEqual(entry, { event: "job_route_error", code: "INTERNAL", cause: "P1001", correlationId: "corr-sintetico-500",
      route: "/internal/v1/jobs" });
  });
});
