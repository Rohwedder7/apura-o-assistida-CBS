import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, test } from "node:test";
import {
  buildRunBody, classifyResultsError, createRun, fetchResults, initialResults, parseRunSearch, buildRunSearch,
  resultsPath, resultsReducer, statusView, toRow, type PaginaResultados, type ResultadoItem,
} from "../src/lib/conciliacoes.ts";
import { CASO_AE } from "../src/lib/fixtures/conciliacao-caso-ae.ts";
import { ApiError } from "../src/lib/api.ts";
import { DEFAULT_RUN_SCOPE, runScopeKey } from "../src/lib/url-state.ts";
import { formatMoney, formatSignedMoney } from "../src/lib/money.ts";

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

type Call = { url: string; init: RequestInit };
function record(responses: Array<{ status: number; body: unknown }>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { "Content-Type": "application/json", "X-Correlation-Id": "corr-sintetico" } });
  }) as typeof fetch;
  return calls;
}

const RUN = "00000000-0000-4000-8000-0000000000aa";
const KEY_B = "35270100123456000100550010000000021000000020";
const resumo = {
  runId: RUN, aprovacaoFiscal: "NAO_APROVADA",
  evidencia: { tipo: "SINTETICA_SOFTWARE", coberturaOrigem: "INJETADA", rfb: 4, sap: 5 },
  manifesto: { escopo: { ambiente: "demo", baseCnpj: "00123456", pa: "2027-01" }, corte: "2027-02-10T12:00:00Z", layout: "sap-sint-1",
    regraVersao: "debito-normal-v1", tolerancia: "0.00", agregacao: { DEBITO_APURADO: "N1_ITENS_DISTINTOS" } },
  hashResultado: "a".repeat(64), chaveExecucao: "b".repeat(64), entradaSha256: "c".repeat(64),
  contagens: { grupos: 5, pares: 3, conciliados: 2, divergentes: 1, dentroDaTolerancia: 0, unilaterais: 2,
    porStatus: { CONCILIADO: 2, DIVERGENTE: 1, SO_SAP: 1, SO_RECEITA: 1 } },
  ponte: { totalSap: "235.10", totalRfb: "250.00", diferencaTotais: "-14.90", somaDeltasPares: "0.10", somaSoSap: "35.00",
    somaSoReceita: "-50.00", ponteCalculada: "-14.90", fecha: true, naoElegiveis: [] },
  totalGrupos: 5, criadoEm: "2027-02-10T12:00:01.123456Z",
};
const itemB: ResultadoItem = {
  id: "00000000-0000-4000-8000-0000000000b2", ordinal: 2,
  identidade: { pa: "2027-01", natureza: "DEBITO", modelo: "55", origem: "0", chave: KEY_B, metrica: "DEBITO_APURADO" },
  status: "DIVERGENTE", motivo: null, ladoObservado: null, rfb: "80.00", sap: "80.10", delta: "0.10", efeitoPonte: "0.10",
  composicao: { rfb: [{ itemId: "rfb-B-1", valor: "80.00" }], sap: [{ itemId: "sap-B-1", valor: "80.10" }] },
};
const page = (itens: ResultadoItem[], proximoCursor: string | null): PaginaResultados =>
  ({ ...resumo, itens, proximoCursor }) as PaginaResultados;

test("deriva: o corpo do POST é idêntico à fixture sintética do servidor (apps/api/tests/fixtures_motor.py)", () => {
  const tests = fileURLToPath(new URL("../../api/tests", import.meta.url));
  const script = "import json,sys; sys.path.insert(0, sys.argv[1]); import fixtures_motor as fx; "
    + "print(json.dumps({'evidenciaTipo': 'SINTETICA_SOFTWARE', **fx.entrada()}))";
  const server = JSON.parse(execFileSync("python3", ["-I", "-c", script, tests], { encoding: "utf8" }));
  assert.deepEqual(buildRunBody(), server);
});

test("POST /api/v1/conciliacoes envia o corpo da fixture, sem Idempotency-Key (ADR 012 D3: idempotência por conteúdo)", async () => {
  const calls = record([{ status: 201, body: { ...resumo, created: true } }]);
  const created = await createRun(buildRunBody());
  assert.equal(created.runId, RUN);
  assert.equal(calls[0].url, "/api/v1/conciliacoes");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(new Headers(calls[0].init.headers).get("Idempotency-Key"), null);
  const body = calls[0].init.body as string;
  // Dinheiro, chave e raiz viajam como texto; nenhum número no lugar de string.
  assert.match(body, /"valor":"80\.10"/);
  assert.match(body, /"baseCnpj":"00123456"/);
  assert.match(body, new RegExp(`"chave":"${KEY_B}"`));
  assert.doesNotMatch(body, /"valor":\d/);
});

test("nova tentativa reenvia o mesmo conteúdo; nova intenção não altera a evidência (mesmo runKey no servidor)", async () => {
  const calls = record([{ status: 503, body: { code: "SERVICE_UNAVAILABLE", message: "Indisponível", correlationId: "c-1" } },
    { status: 201, body: { ...resumo, created: true } }, { status: 200, body: { ...resumo, created: false } }]);
  const body = buildRunBody();
  await assert.rejects(createRun(body), (error: ApiError) => error.status === 503 && error.correlationId === "c-1");
  const retried = await createRun(body);
  const again = await createRun(buildRunBody());
  assert.equal(calls[0].init.body, calls[1].init.body);
  assert.equal(calls[1].init.body, calls[2].init.body);
  assert.equal(retried.created, true);
  assert.equal(again.created, false);
  // A fixture é cópia: alterar uma intenção não contamina a próxima.
  body.sap[0].valor = "1.00";
  assert.equal(buildRunBody().sap[0].valor, "60.00");
});

test("resposta que não declara evidência sintética, cobertura injetada e NAO_APROVADA é recusada (a UI nunca exibe COMPLETA)", async () => {
  record([{ status: 201, body: { ...resumo, created: true, evidencia: { ...resumo.evidencia, coberturaOrigem: "COMPLETA" } } }]);
  await assert.rejects(createRun(buildRunBody()), (error: ApiError) => error.message === "Resposta inesperada do servidor.");
  record([{ status: 201, body: { ...resumo, created: true, aprovacaoFiscal: "APROVADA" } }]);
  await assert.rejects(createRun(buildRunBody()));
  record([{ status: 200, body: page([{ ...itemB, sap: 80.1 } as unknown as ResultadoItem], null) }]);
  await assert.rejects(fetchResults(RUN, DEFAULT_RUN_SCOPE, undefined), (error: ApiError) => error.message === "Resposta inesperada do servidor.");
});

test("GET de resultados: escopo como texto e cursor repassado intacto", async () => {
  assert.equal(resultsPath(RUN, DEFAULT_RUN_SCOPE, undefined), `/v1/conciliacoes/${RUN}/resultados?environment=demo&baseCnpj=00123456&limit=3`);
  const cursor = "eyJoIjoiYWFhYSIsIm8iOjMsInIiOiJ4IiwidiI6MX0";
  const calls = record([{ status: 200, body: page([itemB], "proximo_-cursor") }]);
  const result = await fetchResults(RUN, DEFAULT_RUN_SCOPE, cursor);
  assert.equal(calls[0].url, `/api/v1/conciliacoes/${RUN}/resultados?environment=demo&baseCnpj=00123456&limit=3&cursor=${cursor}`);
  assert.equal(result.proximoCursor, "proximo_-cursor");
  assert.equal(DEFAULT_RUN_SCOPE.raiz, "00123456");
});

test("mapeamento: SAP 80.10 contra Receita 80.00, delta 0.10, tudo como texto", () => {
  const row = toRow(itemB);
  assert.equal(row.sap, "80.10");
  assert.equal(row.rfb, "80.00");
  assert.equal(row.delta, "0.10");
  assert.equal(row.chave, KEY_B);
  assert.equal(typeof row.sap, "string");
  assert.equal(formatMoney(row.sap), "R$ 80,10");
  assert.equal(formatMoney(row.rfb), "R$ 80,00");
  assert.equal(formatSignedMoney(row.delta), "+R$ 0,10");
  assert.deepEqual(statusView(row.status), { situacao: "divergente", label: "Divergente" });
  const unilateral = toRow({ ...itemB, status: "SO_RECEITA", sap: null, delta: null, efeitoPonte: "-50.00" });
  assert.equal(unilateral.sap, null);
  assert.equal(formatSignedMoney(unilateral.delta), "—");
});

test("situação fora do selo de conciliação continua em texto, sem virar cor sozinha", () => {
  assert.deepEqual(statusView("DENTRO_DA_TOLERANCIA"), { label: "Dentro da tolerância" });
  assert.deepEqual(statusView("AMBIGUO"), { label: "Ambíguo" });
  assert.deepEqual(statusView("NAO_COMPARAVEL"), { label: "Não comparável" });
  assert.deepEqual(statusView("NOVO_STATUS"), { label: "Situação não reconhecida" });
});

test("erros: 404 vira não encontrado, 400 CURSOR_INVALID vira mensagem, 403 vira restrito, outros mantêm protocolo", () => {
  assert.equal(classifyResultsError(new ApiError(404, "x", {}, { code: "CONCILIACAO_NAO_ENCONTRADA" })).kind, "notFound");
  const cursor = classifyResultsError(new ApiError(400, "x", {}, { code: "CURSOR_INVALID", correlationId: "c-9" }));
  assert.equal(cursor.kind, "cursor");
  assert.match(cursor.kind === "cursor" ? cursor.message : "", /primeira página/);
  assert.equal(classifyResultsError(new ApiError(403, "x")).kind, "restricted");
  const other = classifyResultsError(new ApiError(503, "Indisponível", {}, { correlationId: "c-2" }));
  assert.equal(other.kind, "error");
  assert.equal(other.kind === "error" && other.error.correlationId, "c-2");
});

test("trocar de execução descarta resultados e totais anteriores; resposta atrasada de outra execução é ignorada", () => {
  const OTHER = "00000000-0000-4000-8000-0000000000bb";
  const SCOPE = runScopeKey(DEFAULT_RUN_SCOPE);
  let state = resultsReducer(initialResults, { type: "load", runId: RUN, scope: SCOPE, cursor: undefined });
  state = resultsReducer(state, { type: "loaded", runId: RUN, scope: SCOPE, cursor: undefined, page: page([itemB], "c1") });
  assert.equal(state.page?.contagens.grupos, 5);
  state = resultsReducer(state, { type: "load", runId: OTHER, scope: SCOPE, cursor: undefined });
  assert.equal(state.page, undefined);
  assert.equal(state.runId, OTHER);
  state = resultsReducer(state, { type: "loaded", runId: RUN, scope: SCOPE, cursor: undefined, page: page([itemB], null) });
  assert.equal(state.page, undefined);
  // Próxima página da mesma execução mantém o resumo até a nova chegar, sem misturar itens.
  state = resultsReducer(state, { type: "loaded", runId: OTHER, scope: SCOPE, cursor: undefined, page: page([itemB], "c1") });
  state = resultsReducer(state, { type: "load", runId: OTHER, scope: SCOPE, cursor: "c1" });
  assert.equal(state.page?.itens.length, 1);
  assert.equal(state.loading, true);
});

test("URL: run e cursor sobrevivem ao reload; valor inválido é descartado", () => {
  assert.deepEqual(parseRunSearch(`?run=${RUN}&cursor=abc_-D`), { run: RUN, cursor: "abc_-D" });
  assert.deepEqual(parseRunSearch("?run=nao-e-uuid&cursor=abc"), { run: undefined, cursor: undefined });
  assert.deepEqual(parseRunSearch(`?run=${RUN}&cursor=a%2Bb`), { run: RUN, cursor: undefined });
  assert.equal(buildRunSearch({ run: RUN, cursor: "abc" }), `?run=${RUN}&cursor=abc`);
  assert.equal(buildRunSearch({ run: undefined, cursor: "abc" }), "");
});

test("fixture: escopo demo, valores e chaves como texto, nenhum número monetário", () => {
  assert.equal(CASO_AE.manifesto.escopo.ambiente, "demo");
  for (const item of [...CASO_AE.rfb, ...CASO_AE.sap]) {
    assert.equal(typeof item.valor, "string");
    assert.equal(item.chave.length, 44);
  }
});
