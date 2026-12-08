import assert from "node:assert/strict";
import { test } from "node:test";
import { buildReconSearch, clampPage, parseCompanyParam, parseReconSearch } from "../src/lib/url-state.ts";

test("estado padrão não gera query", () => {
  const { state, canonical } = parseReconSearch("");
  assert.deepEqual(state, { situacao: undefined, q: "", pagina: 1, doc: undefined });
  assert.equal(canonical, "");
});

test("lê situação, busca, página e documento válidos", () => {
  const { state, canonical } = parseReconSearch("?situacao=divergente&q=%20124%20&pagina=2&doc=3527ABC");
  assert.deepEqual(state, { situacao: "divergente", q: "124", pagina: 2, doc: "3527ABC" });
  assert.equal(canonical, "?situacao=divergente&q=124&pagina=2&doc=3527ABC");
});

test("descarta valores inválidos e devolve URL limpa (N3)", () => {
  const { state, canonical } = parseReconSearch("?situacao=xyz&pagina=-3&doc=%3Cscript%3E&extra=1");
  assert.deepEqual(state, { situacao: undefined, q: "", pagina: 1, doc: undefined });
  assert.equal(canonical, "");
  assert.equal(parseReconSearch("?pagina=1e2").state.pagina, 1);
  assert.equal(parseReconSearch("?pagina=0").state.pagina, 1);
  assert.equal(parseReconSearch(`?q=${"9".repeat(80)}`).state.q.length, 64);
  assert.equal(parseReconSearch("?q=a%00b").state.q, "ab");
});

test("monta query omitindo padrões", () => {
  assert.equal(buildReconSearch({ q: "", pagina: 1 }), "");
  assert.equal(buildReconSearch({ situacao: "so_sap", q: "12", pagina: 1, doc: undefined }), "?situacao=so_sap&q=12");
});

test("ajusta página acima do máximo (N4)", () => {
  assert.equal(clampPage(99, 5, 10), 1);
  assert.equal(clampPage(3, 25, 10), 3);
  assert.equal(clampPage(4, 25, 10), 3);
  assert.equal(clampPage(2, 0, 10), 1);
});

test("aceita só UUID como empresa", () => {
  assert.equal(parseCompanyParam("?empresa=0f8fad5b-d9cb-469f-a165-70867728950e"), "0f8fad5b-d9cb-469f-a165-70867728950e");
  assert.equal(parseCompanyParam("?empresa=1;DROP"), undefined);
  assert.equal(parseCompanyParam(""), undefined);
});
