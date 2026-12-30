import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { ApiError } from "../src/lib/api.ts";
import * as c from "../src/lib/conciliacoes.ts";
import { DEFAULT_RUN_SCOPE, runScopeKey } from "../src/lib/url-state.ts";

/** Filtro por situação da execução aberta (SPEC 05B-2; AT-17 e AT-20). Tudo sintético; `fetch` é sempre falso. */
const RUN = "00000000-0000-4000-8000-0000000000e1";
const OUTRO = "00000000-0000-4000-8000-0000000000e2";
const RES = "00000000-0000-4000-8000-0000000000b2";
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

const ponte = { totalSap: "235.10", totalRfb: "250.00", diferencaTotais: "-14.90", somaDeltasPares: "0.10", somaSoSap: "35.00",
  somaSoReceita: "-50.00", ponteCalculada: "-14.90", fecha: true, naoElegiveis: [] };
const pagina = (filtro?: unknown, porStatus: Record<string, number> = { CONCILIADO: 2, DIVERGENTE: 1, SO_SAP: 1, SO_RECEITA: 1, AMBIGUO: 0 }) => ({
  runId: RUN, aprovacaoFiscal: "NAO_APROVADA",
  evidencia: { tipo: "SINTETICA_SOFTWARE", coberturaOrigem: "INJETADA", rfb: 4, sap: 5 },
  manifesto: { escopo: { ambiente: "demo", baseCnpj: "00123456", pa: "2027-01" }, corte: "2027-02-10T12:00:00Z", layout: "sap-sint-1",
    regraVersao: "debito-normal-v1", tolerancia: "0.00", agregacao: {} },
  hashResultado: "a".repeat(64), chaveExecucao: "b".repeat(64), entradaSha256: "c".repeat(64),
  contagens: { grupos: 5, pares: 3, conciliados: 2, divergentes: 1, dentroDaTolerancia: 0, unilaterais: 2, porStatus },
  ponte, totalGrupos: 5, criadoEm: "2027-02-10T12:00:01Z", itens: [], proximoCursor: null, ...(filtro === undefined ? {} : { filtro }),
}) as unknown as c.PaginaResultados;
const doFiltro = (situacao: string, grupos: number, receita: string | null, sap: string | null, efeitoPonte: string | null) =>
  ({ situacao, grupos, somas: { receita, sap, efeitoPonte } });
function servidor(body: unknown): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => { urls.push(url); return new Response(JSON.stringify(body), { status: 200 }); }) as typeof fetch;
  return urls;
}

// ---- URL ----

test("AT-17: a URL lê e escreve a situação, em minúsculas, e ela sobrevive ao recarregar", () => {
  const search = c.buildRunSearch({ run: RUN, situacao: "SO_SAP", cursor: "abc" });
  assert.equal(search, `?run=${RUN}&situacao=so_sap&cursor=abc`);
  assert.deepEqual(c.parseRunSearch(search), { run: RUN, situacao: "SO_SAP", cursor: "abc" });
  for (const situacao of c.STATUS_RUN) assert.equal(c.parseRunSearch(c.buildRunSearch({ run: RUN, situacao })).situacao, situacao);
  assert.equal(c.situacaoInvalida(search), false);
  assert.equal(c.buildRunSearch({ situacao: "SO_SAP" }), "", "situação só vale com execução");
});

test("situação inválida na URL é recusada junto com o cursor, que era de outro filtro", () => {
  for (const valor of ["OUTRA", "DIVERGENTE", "", "so_sap,divergente"]) {
    const search = `?run=${RUN}&situacao=${valor}&cursor=abc`;
    assert.equal(c.situacaoInvalida(search), true, valor);
    assert.deepEqual(c.parseRunSearch(search), { run: RUN, cursor: undefined });
  }
  assert.equal(c.situacaoInvalida(`?run=${RUN}`), false);
  assert.equal(c.situacaoInvalida("?situacao=OUTRA"), false, "sem execução não há filtro a avisar");
});

test("abrir e fechar o detalhe mantém filtro e página; trocar o escopo limpa filtro, cursor e detalhe", () => {
  const lista = c.buildRunSearch({ run: RUN, situacao: "DIVERGENTE", cursor: "abc", scope: DEFAULT_RUN_SCOPE });
  const aberto = c.openDetailSearch(lista, RES);
  assert.equal(aberto, `${lista}&resultado=${RES}`);
  assert.equal(c.closeDetailSearch(aberto), lista);
  assert.equal(c.changeScopeSearch(aberto, { ...DEFAULT_RUN_SCOPE, pa: "2027-02" }), `?pa=2027-02&run=${RUN}`);
});

// ---- Leitura ----

test("a leitura leva a situação ao servidor e recusa página de outro filtro", async () => {
  const urls = servidor(pagina(doFiltro("DIVERGENTE", 1, "80.00", "80.10", "0.10")));
  await c.fetchResults(RUN, DEFAULT_RUN_SCOPE, "abc", undefined, "DIVERGENTE");
  assert.equal(urls[0], `/api/v1/conciliacoes/${RUN}/resultados?environment=demo&baseCnpj=00123456&limit=3&situacao=DIVERGENTE&cursor=abc`);
  for (const pedida of [undefined, "SO_SAP"] as const) {
    await assert.rejects(c.fetchResults(RUN, DEFAULT_RUN_SCOPE, undefined, undefined, pedida),
      (error: ApiError) => error.message === "Resposta inesperada do servidor.");
  }
  // Servidor que ignorasse o filtro devolveria todas as linhas: também é recusado.
  servidor(pagina(null));
  await assert.rejects(c.fetchResults(RUN, DEFAULT_RUN_SCOPE, undefined, undefined, "DIVERGENTE"));
  assert.equal((await c.fetchResults(RUN, DEFAULT_RUN_SCOPE, undefined)).filtro, null);
});

test("resposta atrasada de outro filtro é ignorada; as contagens ficam enquanto o filtro novo carrega", () => {
  const scope = runScopeKey(DEFAULT_RUN_SCOPE);
  const pedido = (situacao?: c.StatusRun, runId = RUN) => ({ runId, scope, cursor: undefined, situacao });
  const todas = pagina(null);
  let state = c.resultsReducer(c.initialResults, { type: "load", ...pedido() });
  state = c.resultsReducer(state, { type: "loaded", ...pedido(), page: todas });
  state = c.resultsReducer(state, { type: "load", ...pedido("SO_SAP") });
  assert.equal(state.page?.contagens.grupos, 5);
  assert.equal(c.resumoDoFiltro(state.page!, "SO_SAP"), undefined, "a página ainda é do filtro anterior");
  assert.equal(c.resultsReducer(state, { type: "loaded", ...pedido("DIVERGENTE"), page: todas }), state);
  assert.equal(c.resultsReducer(state, { type: "failed", ...pedido(), error: new ApiError(503, "x") }), state);
  const pronta = pagina(doFiltro("SO_SAP", 1, null, "35.00", "35.00"));
  state = c.resultsReducer(state, { type: "loaded", ...pedido("SO_SAP"), page: pronta });
  assert.deepEqual([state.page, state.loading], [pronta, false]);
  assert.equal(c.resultsReducer(state, { type: "load", ...pedido(undefined, OUTRO) }).page, undefined);
});

// ---- Indicador ----

test("AT-17: os indicadores são as contagens da execução, só com quantidade maior que zero, na ordem do motor", () => {
  assert.deepEqual(c.indicadores(pagina().contagens), [
    { status: "CONCILIADO", quantidade: 2 }, { status: "DIVERGENTE", quantidade: 1 }, { status: "SO_RECEITA", quantidade: 1 },
    { status: "SO_SAP", quantidade: 1 }]);
});

test("AT-20: quantidade e somas do filtro; Todas usa a ponte e diz o que fica fora", () => {
  assert.deepEqual(c.resumoDoFiltro(pagina(null), undefined),
    { grupos: 5, somas: { receita: "250.00", sap: "235.10", efeito: "-14.90" }, fora: 0 });
  assert.deepEqual(c.resumoDoFiltro(pagina(doFiltro("SO_SAP", 1, null, "35.00", "35.00")), "SO_SAP"),
    { grupos: 1, somas: { receita: null, sap: "35.00", efeito: "35.00" }, fora: 0 });
  assert.deepEqual(c.resumoDoFiltro(pagina(doFiltro("COBERTURA_PENDENTE", 2, null, null, null)), "COBERTURA_PENDENTE"),
    { grupos: 2, somas: null, fora: 0 });
  const comPendentes = pagina(null, { CONCILIADO: 1, COBERTURA_PENDENTE: 2, AMBIGUO: 1, NAO_COMPARAVEL: 1 });
  assert.equal(c.resumoDoFiltro(comPendentes, undefined)?.fora, 4);
});

// ---- Montagem da tela (leitura do fonte; não é teste de renderização) ----

test("a tela liga o filtro à URL, à leitura, à paginação e à exportação", () => {
  const fonte = readFileSync(new URL("../src/pages/runs/index.tsx", import.meta.url), "utf8");
  for (const trecho of [
    "navigate(`${PATH}${buildRunSearch({ run, situacao: next, scope })}`)", // trocar o filtro: sem cursor nem resultado
    "buildRunSearch({ run, situacao, cursor: next, scope })", // paginar mantém o filtro
    "buildRunSearch({ run: id, scope })", // abrir outra execução limpa o filtro
    "pilhaDaLista(back, run, scopeKey, situacao, cursor)", "stack: [...nextStack, next]",
    "[run, cursor, attempt, scopeKey, situacao]", "nesta página de", "Ver todas",
    "A situação indicada no endereço não é válida."]) {
    assert.ok(fonte.includes(trecho), `index.tsx sem ${trecho}`);
  }
});
