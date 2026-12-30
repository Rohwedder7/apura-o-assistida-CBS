import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  buildRunSearch, classifyDetailError, closeDetailSearch, detailFocusPlan, detailPath, fetchDetail, openDetailSearch,
  type PaginasAnteriores, parseResultadoParam, parseRunSearch, pilhaDaLista, toDetailView, type ResultadoDetalhe,
} from "../src/lib/conciliacoes.ts";
import { ApiError } from "../src/lib/api.ts";
import { DEFAULT_RUN_SCOPE, parseRunScope, runScopeKey } from "../src/lib/url-state.ts";
import { formatMoney, formatSignedMoney } from "../src/lib/money.ts";

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

function respond(status: number, body: unknown): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "X-Correlation-Id": "corr-sintetico" } });
  }) as typeof fetch;
  return urls;
}

const RUN = "00000000-0000-4000-8000-0000000000aa";
const RES = "00000000-0000-4000-8000-0000000000b2";
const CURSOR = "eyJoIjoiYWFhYSIsIm8iOjMsInIiOiJ4IiwidiI6MX0";
const KEY_B = "35270100123456000100550010000000021000000020";
const detalhe = {
  id: RES, runId: RUN, aprovacaoFiscal: "NAO_APROVADA",
  evidencia: { tipo: "SINTETICA_SOFTWARE", coberturaOrigem: "INJETADA", rfb: 4, sap: 5 },
  hashResultado: "a".repeat(64), criadoEm: "2027-02-10T12:00:01.123456Z", ordinal: 2,
  identidade: { pa: "2027-01", natureza: "DEBITO", modelo: "55", origem: "0", chave: KEY_B, metrica: "DEBITO_APURADO" },
  status: "DIVERGENTE", motivo: null, ladoObservado: null, rfb: "80.00", sap: "80.10", delta: "0.10", efeitoPonte: "0.10",
  linhasRfb: [{ itemId: "rfb-B-1", valor: "80.00" }], linhasSap: [{ itemId: "sap-B-1", valor: "80.10" }],
  rastreabilidade: "ITEM_ID_INJETADO",
};

test("URL: resultado convive com run e cursor e sobrevive ao reload", () => {
  const search = buildRunSearch({ run: RUN, cursor: CURSOR, resultado: RES });
  assert.equal(search, `?run=${RUN}&cursor=${CURSOR}&resultado=${RES}`);
  assert.deepEqual(parseResultadoParam(search), { kind: "ok", id: RES });
  // O parser da lista continua devolvendo só execução e cursor (contrato da fatia 2 inalterado).
  assert.deepEqual(parseRunSearch(search), { run: RUN, cursor: CURSOR });
  assert.deepEqual(parseResultadoParam(`?run=${RUN}`), { kind: "none" });
  assert.equal(buildRunSearch({ run: undefined, resultado: RES }), "");
});

test("URL: resultado fora do formato ou sem execução é inválido (a tela fecha o detalhe com aviso)", () => {
  assert.deepEqual(parseResultadoParam(`?run=${RUN}&resultado=nao-e-uuid`), { kind: "invalid", value: "nao-e-uuid" });
  assert.deepEqual(parseResultadoParam(`?resultado=${RES}`), { kind: "invalid", value: RES });
  assert.deepEqual(parseResultadoParam(`?run=x&resultado=${RES}`), { kind: "invalid", value: RES });
  assert.deepEqual(parseResultadoParam(`?run=${RUN}&resultado=`), { kind: "invalid", value: "" });
});

test("abrir e fechar o detalhe preservam a mesma página (mesmo cursor)", () => {
  const open = openDetailSearch(`?run=${RUN}&cursor=${CURSOR}`, RES);
  assert.equal(open, `?run=${RUN}&cursor=${CURSOR}&resultado=${RES}`);
  assert.equal(closeDetailSearch(open), `?run=${RUN}&cursor=${CURSOR}`);
  assert.equal(closeDetailSearch(`?run=${RUN}&resultado=${RES}`), `?run=${RUN}`);
  // Resultado inválido também fecha preservando a página.
  assert.equal(closeDetailSearch(`?run=${RUN}&cursor=${CURSOR}&resultado=lixo`), `?run=${RUN}&cursor=${CURSOR}`);
});

test("GET do detalhe: escopo como texto e id codificado", async () => {
  assert.equal(detailPath(RES, DEFAULT_RUN_SCOPE), `/v1/resultados/${RES}?environment=demo&baseCnpj=00123456`);
  const urls = respond(200, detalhe);
  const result = await fetchDetail(RES, DEFAULT_RUN_SCOPE);
  assert.equal(urls[0], `/api/v1/resultados/${RES}?environment=demo&baseCnpj=00123456`);
  assert.equal(result.rastreabilidade, "ITEM_ID_INJETADO");
});

test("mapeamento do detalhe: SAP 80.10, Receita 80.00, delta 0.10 em string, linhas e rastreabilidade em texto", () => {
  const view = toDetailView(detalhe as ResultadoDetalhe);
  assert.equal(view.sap, "80.10");
  assert.equal(view.rfb, "80.00");
  assert.equal(view.delta, "0.10");
  assert.equal(typeof view.delta, "string");
  assert.equal(formatMoney(view.sap), "R$ 80,10");
  assert.equal(formatMoney(view.rfb), "R$ 80,00");
  assert.equal(formatSignedMoney(view.delta), "+R$ 0,10");
  assert.equal(view.chave, KEY_B);
  assert.deepEqual(view.linhasRfb, [{ itemId: "rfb-B-1", valor: "80.00" }]);
  assert.deepEqual(view.linhasSap, [{ itemId: "sap-B-1", valor: "80.10" }]);
  assert.equal(view.status.label, "Divergente");
  assert.match(view.rastreabilidade, /identificador do item declarado na evidência sintética/);
  assert.equal(view.motivo, undefined);
  const pendente = toDetailView({ ...detalhe, status: "COBERTURA_PENDENTE", motivo: "COBERTURA_NAO_COMPROVADA", ladoObservado: "RFB",
    sap: null, delta: null, efeitoPonte: null, linhasSap: [] } as ResultadoDetalhe);
  assert.equal(pendente.motivo, "Cobertura não comprovada");
  assert.equal(pendente.ladoObservado, "Receita");
  assert.equal(pendente.sap, null);
  assert.equal(toDetailView({ ...detalhe, motivo: "OUTRO" } as ResultadoDetalhe).motivo, "Motivo não reconhecido");
});

test("schema do detalhe só aceita NAO_APROVADA, SINTETICA_SOFTWARE, INJETADA e ITEM_ID_INJETADO; dinheiro só como string", async () => {
  const unexpected = (error: ApiError) => error.message === "Resposta inesperada do servidor.";
  for (const body of [
    { ...detalhe, aprovacaoFiscal: "APROVADA" },
    { ...detalhe, evidencia: { ...detalhe.evidencia, tipo: "REAL" } },
    { ...detalhe, evidencia: { ...detalhe.evidencia, coberturaOrigem: "COMPLETA" } },
    { ...detalhe, rastreabilidade: "PONTEIRO_SAP" },
    { ...detalhe, sap: 80.1 },
    { ...detalhe, linhasSap: [{ itemId: "sap-B-1", valor: 80.1 }] },
  ]) {
    respond(200, body);
    await assert.rejects(fetchDetail(RES, DEFAULT_RUN_SCOPE), unexpected);
  }
});

test("erros do detalhe: 404 vira não encontrado, 403 restrito, outros mantêm protocolo", async () => {
  respond(404, { code: "RESULTADO_NAO_ENCONTRADO", message: "Não encontrado", correlationId: "c-404" });
  const failure = await fetchDetail(RES, DEFAULT_RUN_SCOPE).then(() => undefined, (error: ApiError) => error);
  assert.ok(failure);
  assert.deepEqual(classifyDetailError(failure), { kind: "notFound" });
  assert.deepEqual(classifyDetailError(new ApiError(403, "x")), { kind: "restricted" });
  const other = classifyDetailError(new ApiError(503, "Indisponível", {}, { correlationId: "c-2" }));
  assert.equal(other.kind === "error" && other.error.correlationId, "c-2");
});

test("foco: abrir vai ao título; fechar devolve ao botão Detalhe da mesma linha; sem botão, ao título dos resultados", () => {
  assert.deepEqual(detailFocusPlan(undefined, RES, true), { kind: "heading" });
  assert.deepEqual(detailFocusPlan(RES, RES, true), { kind: "none" });
  assert.deepEqual(detailFocusPlan(RES, undefined, true), { kind: "trigger", id: RES });
  assert.deepEqual(detailFocusPlan(RES, undefined, false), { kind: "results" });
  const other = "00000000-0000-4000-8000-0000000000b3";
  assert.deepEqual(detailFocusPlan(RES, other, true), { kind: "heading" });
  assert.deepEqual(detailFocusPlan(undefined, undefined, true), { kind: "none" });
});

test("AT-20: na 2ª página do filtro, abrir e fechar o detalhe conserva filtro, cursor e páginas anteriores e devolve o foco à linha", () => {
  const escopo = { ...DEFAULT_RUN_SCOPE, pa: "2027-02" };
  const pilha = (back: PaginasAnteriores, search: string) => {
    const { run, cursor, situacao } = parseRunSearch(search);
    return pilhaDaLista(back, run, runScopeKey(parseRunScope(search)), situacao, cursor);
  };
  const lista = buildRunSearch({ run: RUN, situacao: "DIVERGENTE", cursor: CURSOR, scope: escopo });
  // Avançar da 1ª página (sem cursor) guarda essa página e a atual.
  const back: PaginasAnteriores = { run: RUN, scope: runScopeKey(escopo), situacao: "DIVERGENTE", stack: [undefined, CURSOR] };
  const aberto = openDetailSearch(lista, RES);
  const fechado = closeDetailSearch(aberto);
  assert.deepEqual(parseResultadoParam(aberto), { kind: "ok", id: RES });
  assert.equal(fechado, lista);
  for (const search of [lista, aberto, fechado]) {
    assert.deepEqual(parseRunSearch(search), { run: RUN, situacao: "DIVERGENTE", cursor: CURSOR });
    assert.deepEqual(pilha(back, search), [undefined], "Anterior continua levando à 1ª página");
  }
  assert.deepEqual(detailFocusPlan(undefined, RES, true), { kind: "heading" });
  assert.deepEqual(detailFocusPlan(RES, undefined, true), { kind: "trigger", id: RES });
  // Em outra execução, escopo ou filtro a pilha não vale: os cursores são de outra lista.
  for (const outra of [
    buildRunSearch({ run: RES, situacao: "DIVERGENTE", cursor: CURSOR, scope: escopo }),
    buildRunSearch({ run: RUN, situacao: "DIVERGENTE", cursor: CURSOR }),
    buildRunSearch({ run: RUN, situacao: "SO_SAP", cursor: CURSOR, scope: escopo }),
    buildRunSearch({ run: RUN, cursor: CURSOR, scope: escopo }),
  ]) assert.deepEqual(pilha(back, outra), []);
});

test("AT-20: Voltar e Avançar do navegador mudam só o cursor; a página anterior acompanha a página exibida", () => {
  const scope = runScopeKey(DEFAULT_RUN_SCOPE);
  let back: PaginasAnteriores = { stack: [] };
  const anteriores = (cursor?: string) => pilhaDaLista(back, RUN, scope, "DIVERGENTE", cursor);
  // Mesma gravação de `go` em index.tsx: as páginas anteriores e a de destino. O navegador não passa por aqui.
  const ir = (destino: string | undefined, pilha: (string | undefined)[]) => {
    back = { run: RUN, scope, situacao: "DIVERGENTE", stack: [...pilha, destino] };
  };
  const proxima = (atual: string | undefined, destino: string) => ir(destino, [...anteriores(atual), atual]);
  const anterior = (atual: string) => ir(anteriores(atual).at(-1), anteriores(atual).slice(0, -1));

  assert.deepEqual(anteriores(undefined), []);
  proxima(undefined, "p2");
  assert.deepEqual(anteriores("p2"), [undefined]);
  assert.deepEqual(anteriores(undefined), [], "Voltar à 1ª página desativa Anterior");
  proxima("p2", "p3");
  assert.deepEqual(anteriores("p3"), [undefined, "p2"]);
  assert.deepEqual(anteriores("p2"), [undefined], "Voltar uma vez");
  assert.deepEqual(anteriores(undefined), [], "Voltar duas vezes");
  assert.deepEqual([anteriores("p2"), anteriores("p3")], [[undefined], [undefined, "p2"]], "Avançar");
  // Voltar duas vezes e usar Próxima não repete a 1ª página na pilha.
  proxima(undefined, "p2");
  assert.deepEqual(anteriores("p2"), [undefined]);
  // Anterior depois de Voltar (da 3ª para a 2ª) leva à 1ª.
  proxima("p2", "p3");
  anterior("p2");
  assert.deepEqual(anteriores(undefined), []);
  // Botão Anterior (3ª para 2ª) e Voltar à 3ª: fora do percurso guardado, vale Primeira página, nunca um salto errado.
  proxima(undefined, "p2");
  proxima("p2", "p3");
  anterior("p3");
  assert.deepEqual(anteriores("p2"), [undefined]);
  assert.deepEqual(anteriores("p3"), []);
});
