import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import {
  buildRunSearch, changeScopeSearch, closeDetailSearch, detailFocusPlan, detailPath, fetchDetail, fetchResults,
  initialResults, openDetailSearch, resultsPath, resultsReducer, runScopeMismatch, type PaginaResultados,
} from "../src/lib/conciliacoes.ts";
import { CASO_AE } from "../src/lib/fixtures/conciliacao-caso-ae.ts";
import {
  DEFAULT_RUN_SCOPE, mergeScopeOptions, parseRunScope, raizFromCnpj, runScopeKey, type RunScope,
} from "../src/lib/url-state.ts";

// 05A fatia 4 · escopo (ambiente, raiz, PA) de /execucoes na URL; troca de escopo sem misturar totais.

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

const RUN = "00000000-0000-4000-8000-0000000000aa";
const RES = "00000000-0000-4000-8000-0000000000b2";
const CURSOR = "eyJoIjoiYWFhYSIsIm8iOjMsInIiOiJ4IiwidiI6MX0";
const OUTRA: RunScope = { ambiente: "demo", raiz: "SINTE001", pa: "2027-02" };

function urls(): string[] {
  const seen: string[] = [];
  globalThis.fetch = (async (url: string) => {
    seen.push(url);
    return new Response(JSON.stringify({ code: "CONCILIACAO_NAO_ENCONTRADA", message: "x" }), { status: 404, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return seen;
}

const pageOf = (escopo: { ambiente: string; baseCnpj: string; pa: string }, grupos: number) => ({
  runId: RUN, manifesto: { escopo }, contagens: { grupos }, itens: [], proximoCursor: null,
}) as unknown as PaginaResultados;

test("padrão do escopo deriva da fixture A–E (nada inventado): demo, raiz 00123456, PA 2027-01", () => {
  assert.deepEqual(DEFAULT_RUN_SCOPE, {
    ambiente: CASO_AE.manifesto.escopo.ambiente, raiz: CASO_AE.manifesto.escopo.baseCnpj, pa: CASO_AE.manifesto.escopo.pa,
  });
  assert.deepEqual(parseRunScope(""), DEFAULT_RUN_SCOPE);
});

test("round-trip: raiz, PA e ambiente sobrevivem na URL junto de execução, cursor e resultado", () => {
  const search = buildRunSearch({ scope: OUTRA, run: RUN, cursor: CURSOR, resultado: RES });
  assert.equal(search, `?raiz=SINTE001&pa=2027-02&run=${RUN}&cursor=${CURSOR}&resultado=${RES}`);
  assert.deepEqual(parseRunScope(search), OUTRA);
  // Padrões ficam fora da URL canônica (convenção de url-state); o link sem escopo reabre o escopo padrão.
  assert.equal(buildRunSearch({ scope: DEFAULT_RUN_SCOPE, run: RUN }), `?run=${RUN}`);
  // Escopo fora do padrão sem execução também vai para a URL (link copiado reabre o mesmo escopo vazio).
  assert.equal(buildRunSearch({ scope: OUTRA }), "?raiz=SINTE001&pa=2027-02");
  assert.deepEqual(parseRunScope(buildRunSearch({ scope: OUTRA })), OUTRA);
  assert.equal(buildRunSearch({ scope: { ...DEFAULT_RUN_SCOPE, pa: "2027-02" }, run: RUN }), `?pa=2027-02&run=${RUN}`);
  // Abrir e fechar o detalhe preserva o escopo.
  const scoped = `?raiz=SINTE001&pa=2027-02&run=${RUN}&cursor=${CURSOR}`;
  assert.equal(openDetailSearch(scoped, RES), `${scoped}&resultado=${RES}`);
  assert.equal(closeDetailSearch(`${scoped}&resultado=${RES}`), scoped);
});

test("PA, raiz e ambiente inválidos caem no padrão sem lançar", () => {
  for (const search of ["?pa=2027-13", "?pa=2027-1", "?pa=1999-01", "?pa=abc", "?pa=", "?pa=2027-01%00", "?pa=%E0%A4%A"]) {
    assert.doesNotThrow(() => parseRunScope(search));
    assert.equal(parseRunScope(search).pa, DEFAULT_RUN_SCOPE.pa, search);
  }
  for (const search of ["?raiz=abc", "?raiz=sinte001", "?raiz=123456789", "?raiz=<script>", "?raiz="]) {
    assert.equal(parseRunScope(search).raiz, DEFAULT_RUN_SCOPE.raiz, search);
  }
  // O servidor só aceita demo (422 nos demais): qualquer outro ambiente cai em demo, nunca vai para a requisição.
  assert.equal(parseRunScope("?ambiente=producao").ambiente, "demo");
  assert.equal(parseRunScope("?ambiente=homologacao&raiz=SINTE001").raiz, "SINTE001");
});

test("trocar o escopo remove resultado e cursor e preserva execução e a outra dimensão do escopo", () => {
  const search = `?raiz=SINTE001&pa=2027-02&run=${RUN}&cursor=${CURSOR}&resultado=${RES}`;
  assert.equal(changeScopeSearch(search, { ...OUTRA, raiz: "00123456" }), `?pa=2027-02&run=${RUN}`);
  assert.equal(changeScopeSearch(search, { ...OUTRA, pa: "2027-01" }), `?raiz=SINTE001&run=${RUN}`);
  // Sem execução: só o escopo.
  assert.equal(changeScopeSearch("?cursor=abc", OUTRA), "?raiz=SINTE001&pa=2027-02");
});

test("requisições usam o escopo da URL como texto: raiz alfanumérica vai intacta", async () => {
  assert.equal(resultsPath(RUN, OUTRA, undefined), `/v1/conciliacoes/${RUN}/resultados?environment=demo&baseCnpj=SINTE001&limit=3`);
  assert.equal(detailPath(RES, OUTRA), `/v1/resultados/${RES}?environment=demo&baseCnpj=SINTE001`);
  const seen = urls();
  await assert.rejects(fetchResults(RUN, OUTRA, CURSOR));
  await assert.rejects(fetchDetail(RES, OUTRA));
  assert.equal(seen[0], `/api/v1/conciliacoes/${RUN}/resultados?environment=demo&baseCnpj=SINTE001&limit=3&cursor=${CURSOR}`);
  assert.equal(seen[1], `/api/v1/resultados/${RES}?environment=demo&baseCnpj=SINTE001`);
});

test("reducer: trocar o escopo na mesma execução descarta os totais antes do refetch; resposta tardia do escopo antigo é ignorada", () => {
  const antigo = runScopeKey(DEFAULT_RUN_SCOPE);
  const novo = runScopeKey(OUTRA);
  let state = resultsReducer(initialResults, { type: "load", runId: RUN, scope: antigo, cursor: undefined });
  state = resultsReducer(state, { type: "loaded", runId: RUN, scope: antigo, cursor: undefined, page: pageOf({ ambiente: "demo", baseCnpj: "00123456", pa: "2027-01" }, 5) });
  assert.equal(state.page?.contagens.grupos, 5);
  // Mesma execução, outro escopo: nenhum total antigo fica visível enquanto o novo carrega.
  state = resultsReducer(state, { type: "load", runId: RUN, scope: novo, cursor: undefined });
  assert.equal(state.page, undefined);
  assert.equal(state.loading, true);
  assert.equal(state.scope, novo);
  // Resposta e falha atrasadas do escopo antigo não entram.
  state = resultsReducer(state, { type: "loaded", runId: RUN, scope: antigo, cursor: undefined, page: pageOf({ ambiente: "demo", baseCnpj: "00123456", pa: "2027-01" }, 5) });
  assert.equal(state.page, undefined);
  state = resultsReducer(state, { type: "failed", runId: RUN, scope: antigo, cursor: undefined, error: new Error("x") as never });
  assert.equal(state.error, undefined);
  assert.equal(state.loading, true);
  // A resposta do escopo novo entra.
  state = resultsReducer(state, { type: "loaded", runId: RUN, scope: novo, cursor: undefined, page: pageOf({ ambiente: "demo", baseCnpj: "SINTE001", pa: "2027-01" }, 0) });
  assert.equal(state.page?.contagens.grupos, 0);
  // Mesmo escopo, próxima página: o resumo continua até a nova chegar (comportamento da fatia 2 preservado).
  state = resultsReducer(state, { type: "load", runId: RUN, scope: novo, cursor: "c1" });
  assert.equal(state.page?.contagens.grupos, 0);
});

test("PA ou raiz da execução diferente do escopo selecionado vira vazio honesto, nunca totais de outro PA", () => {
  const escopo = { ambiente: "demo", baseCnpj: "00123456", pa: "2027-01" };
  assert.equal(runScopeMismatch(escopo, DEFAULT_RUN_SCOPE), undefined);
  assert.deepEqual(runScopeMismatch(escopo, { ...DEFAULT_RUN_SCOPE, pa: "2027-02" }), { kind: "pa", runPa: "2027-01" });
  assert.deepEqual(runScopeMismatch(escopo, { ...DEFAULT_RUN_SCOPE, raiz: "SINTE001" }), { kind: "raiz", runRaiz: "00123456" });
});

test("foco: trocar o escopo leva ao h2 da lista mesmo com o detalhe aberto; Voltar com detalhe leva ao título do detalhe", () => {
  assert.deepEqual(detailFocusPlan(RES, undefined, true, true), { kind: "results" });
  assert.deepEqual(detailFocusPlan(undefined, undefined, false, true), { kind: "results" });
  assert.deepEqual(detailFocusPlan(undefined, RES, false, true), { kind: "heading" });
  // Sem troca de escopo, o comportamento da fatia 3 continua.
  assert.deepEqual(detailFocusPlan(RES, undefined, true, false), { kind: "trigger", id: RES });
  assert.deepEqual(detailFocusPlan(undefined, undefined, false, false), { kind: "none" });
});

test("opções do seletor: só valores existentes (fixture, empresas cadastradas, URL), sem duplicar", () => {
  assert.equal(raizFromCnpj("SINTE001000144"), "SINTE001");
  assert.equal(raizFromCnpj("SI.NTE.001/0001-44"), "SINTE001");
  assert.equal(raizFromCnpj("curto"), undefined);
  assert.deepEqual(mergeScopeOptions(["00123456"], ["SINTE001", "00123456", undefined], ["SINTE001"]), ["00123456", "SINTE001"]);
});

test("/conciliacoes: colunas estáveis (fora do componente), para o Voltar não remontar o botão Detalhe", () => {
  const source = readFileSync(new URL("../src/pages/reconciliations/results.tsx", import.meta.url), "utf8");
  const component = source.slice(source.indexOf("export function Results"));
  assert.doesNotMatch(component, /ColumnDef<ViewRow>\[\]\s*=/, "colunas recriadas a cada render remontam as células");
  assert.match(source, /^const columns: ColumnDef<ViewRow>\[\] = \[/m);
  // O botão sai do corpo da tabela, não de flexRender (mesmo padrão de /execucoes).
  assert.match(component, /cell\.column\.id === "acao"\s*\?\s*<DetailButton/);
});
