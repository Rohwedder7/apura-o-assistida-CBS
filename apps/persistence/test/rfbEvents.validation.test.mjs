// SPEC 06F-3 · recordEvent, logEvent e a leitura de eventos sem banco (transação simulada). Somente dados sintéticos.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { logEvent } from "../dist/log.js";
import { recordEvent } from "../dist/rfbEvents.js";
import { AUTH, server, untouchablePrisma } from "./helpers.mjs";

const ISCA = "isca-0123456789";

function captureStderr(work) {
  const lines = [];
  const original = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => {
    lines.push(String(chunk));
    return typeof rest.at(-1) === "function" ? (rest.at(-1)(), true) : true;
  };
  return Promise.resolve().then(work).finally(() => { process.stderr.write = original; }).then((value) => ({
    value, entries: lines.join("").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)),
  }));
}

/** Transação falsa: registra o SQL de cada $executeRaw; `failOn` faz falhar a instrução que contém o texto. */
function fakeTx(failOn) {
  const statements = [];
  return {
    statements,
    $executeRaw(strings) {
      const sql = strings.join("?");
      statements.push(sql.trim().split(/\s+/).slice(0, 4).join(" "));
      if (failOn && sql.includes(failOn)) {
        return Promise.reject(Object.assign(new Error(`falha ${ISCA}`), { code: "P2010" }));
      }
      return Promise.resolve(1);
    },
  };
}

const base = {
  tipo: "CONFIG_ALTERADA", origem: "api", codigo: "AMBIENTE", resultado: "SUCESSO", correlationId: "corr-unit-1",
  ambiente: "producao", versaoConfig: 2,
};

describe("recordEvent", () => {
  test("grava sob SAVEPOINT e libera", async () => {
    const tx = fakeTx();
    assert.equal(await recordEvent(tx, base), true);
    assert.deepEqual(tx.statements.map((sql) => sql.split(" ")[0]), ["SAVEPOINT", "INSERT", "RELEASE"]);
  });

  test("demo nunca toca o banco", async () => {
    const tx = fakeTx();
    assert.equal(await recordEvent(tx, { ...base, ambiente: "demo" }), true);
    assert.deepEqual(tx.statements, []);
  });

  test("INSERT que falha: ROLLBACK TO SAVEPOINT, não relança e loga só tipo, causa e correlationId", async () => {
    const tx = fakeTx("INSERT");
    const { value, entries } = await captureStderr(() => recordEvent(tx, base));
    assert.equal(value, false);
    assert.deepEqual(tx.statements.map((sql) => sql.split(" ").slice(0, 2).join(" ")),
      ["SAVEPOINT rfb_event", "INSERT INTO", "ROLLBACK TO", "RELEASE SAVEPOINT"]);
    assert.deepEqual(entries, [{ event: "rfb_event_failed", tipo: "CONFIG_ALTERADA", cause: "P2010",
      correlationId: "corr-unit-1" }]);
    assert.ok(!JSON.stringify(entries).includes(ISCA));
  });

  test("valor fora do contrato não vai ao banco (INVALID) e não ecoa o valor", async () => {
    for (const bad of [{ codigo: `texto ${ISCA}` }, { tipo: "OUTRO" }, { resultado: "OK" }, { versaoConfig: 0 },
      { atorId: ISCA }, { duracaoMs: -1 }]) {
      const tx = fakeTx();
      const { value, entries } = await captureStderr(() => recordEvent(tx, { ...base, ...bad }));
      assert.equal(value, false, JSON.stringify(bad));
      assert.deepEqual(tx.statements, []);
      assert.equal(entries[0].cause, "INVALID");
      assert.ok(!JSON.stringify(entries).includes(ISCA));
    }
  });

  test("correlationId fora do formato: recusa e o log omite o valor", async () => {
    const tx = fakeTx();
    const { entries } = await captureStderr(() => recordEvent(tx, { ...base, correlationId: `x ${ISCA}` }));
    assert.deepEqual(entries, [{ event: "rfb_event_failed", tipo: "CONFIG_ALTERADA", cause: "INVALID" }]);
  });
});

describe("logEvent", () => {
  test("lista permitida e padrão por chave; nunca lança", async () => {
    const { entries } = await captureStderr(() => {
      logEvent("job_route_error", { code: "INTERNAL", cause: "P1001", correlationId: "c-1", route: "/internal/v1/jobs",
        mensagem: ISCA, tipo: `x ${ISCA}` });
      logEvent(`Evento ${ISCA}`, { code: "X" });
      logEvent("ok", { jobId: "00000000-0000-4000-8000-000000000001", code: { toString: () => ISCA } });
    });
    assert.deepEqual(entries, [
      { event: "job_route_error", code: "INTERNAL", cause: "P1001", correlationId: "c-1", route: "/internal/v1/jobs" },
      { event: "ok", jobId: "00000000-0000-4000-8000-000000000001" },
    ]);
  });
});

describe("GET /internal/v1/rfb-events (validação sem banco)", () => {
  test("filtro fora do contrato = 400 INVALID sem tocar o Prisma", async () => {
    const { prisma, state } = untouchablePrisma();
    const app = server(prisma);
    try {
      for (const query of ["limit=0", "limit=51", "environment=demo", "tipo=OUTRO", "resultado=OK", "jobId=x",
        "empresaId=1", "before=0", "correlationId=a%20b"]) {
        const response = await app.inject({ method: "GET", url: `/internal/v1/rfb-events?${query}`, headers: AUTH });
        assert.equal(response.statusCode, 400, query);
        assert.equal(response.json().code, "INVALID");
      }
    } finally {
      await app.close();
    }
    assert.deepEqual(state.touched, []);
  });
});
