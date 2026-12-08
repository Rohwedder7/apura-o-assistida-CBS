// JSON canônico e hash do payload de job (SPEC 01B). O vetor é compartilhado com o teste Python.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { CanonicalError, canonicalJson, jobPayloadHash, sha256Hex } from "../dist/canonical.js";
import { FIXTURES_DIR } from "./helpers.mjs";

const vectors = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "canonical-vectors.json"), "utf8"));

describe("canonicalJson: vetor compartilhado", () => {
  for (const vector of vectors.valid) {
    test(`válido: ${vector.name}`, () => {
      const canonical = canonicalJson(JSON.parse(vector.json));
      assert.equal(canonical, vector.canonical);
      assert.equal(sha256Hex(canonical), vector.sha256);
    });
  }
  for (const vector of vectors.invalid) {
    test(`inválido: ${vector.name}`, () => {
      assert.throws(() => canonicalJson(JSON.parse(vector.json)), CanonicalError);
    });
  }
});

describe("canonicalJson: valores fora do JSON", () => {
  for (const [name, value] of [
    ["NaN", { a: Number.NaN }], ["Infinity", [Number.POSITIVE_INFINITY]], ["undefined", { a: undefined }],
    ["bigint", { a: 1n }], ["Date", { a: new Date(0) }], ["função", { a: () => 1 }], ["símbolo", [Symbol("x")]],
  ]) {
    test(`rejeita ${name}`, () => assert.throws(() => canonicalJson(value), CanonicalError));
  }

  test("rejeita aninhamento acima do limite sem estourar a pilha", () => {
    let deep = 1;
    for (let index = 0; index < 5000; index += 1) deep = [deep];
    assert.throws(() => canonicalJson(deep), CanonicalError);
  });

  test("a mensagem de erro nunca ecoa o valor", () => {
    const marker = "MARCADOR-SINTETICO-CANONICO";
    try {
      canonicalJson({ [marker]: 1.5 });
      assert.fail("deveria rejeitar");
    } catch (error) {
      assert.ok(error instanceof CanonicalError);
      assert.ok(!String(error.message).includes(marker));
    }
  });
});

describe("jobPayloadHash", () => {
  test("hash = sha256(canonical({payload, syncRequestId})) e independe da ordem das chaves", () => {
    const withoutRequest = vectors.valid.find((vector) => vector.name === "envelope de job sem syncRequestId");
    const envelope = JSON.parse(withoutRequest.json);
    assert.equal(jobPayloadHash(envelope.payload, undefined), withoutRequest.sha256);
    assert.equal(jobPayloadHash(envelope.payload, null), withoutRequest.sha256);
    const reordered = { window: { end: "2026-11-30", start: "2026-11-01" }, feed: "DEBITOS" };
    assert.equal(jobPayloadHash(reordered, null), withoutRequest.sha256);

    const withRequest = vectors.valid.find((vector) => vector.name === "envelope de job com syncRequestId");
    const other = JSON.parse(withRequest.json);
    assert.equal(jobPayloadHash(other.payload, other.syncRequestId), withRequest.sha256);
    assert.notEqual(jobPayloadHash(other.payload, null), withRequest.sha256);
  });
});
