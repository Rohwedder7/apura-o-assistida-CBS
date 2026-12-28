import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { ApiError } from "../src/lib/api.ts";
import { contagensTexto, runHeader, initialResults } from "../src/lib/conciliacoes.ts";
import * as lista from "../src/lib/execucoes-lista.ts";
import type { RunScope } from "../src/lib/url-state.ts";

/** Lista das execuções registradas de uma raiz e PA (SPEC 04A-2b.4; contrato no adendo do ADR 012). Tudo sintético. */
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

const ESCOPO: RunScope = { ambiente: "demo", raiz: "00ABC456", pa: "2026-08" };
const RUN = "0a1b2c3d-0000-4000-8000-0000000000e1";
const porStatus = { CONCILIADO: 1, DIVERGENTE: 1, COBERTURA_PENDENTE: 2, AMBIGUO: 1 };
const contagens = { grupos: 5, pares: 2, conciliados: 1, divergentes: 1, dentroDaTolerancia: 0, unilaterais: 0, porStatus };
const gravada = {
  runId: RUN, evidenciaTipo: "DADOS_GRAVADOS", corte: "2026-09-15T01:30:00.123456Z", criadoEm: "2026-09-15T01:31:00.123456Z",
  totalGrupos: 5, contagens,
} as const;
const sintetica = { ...gravada, evidenciaTipo: "SINTETICA_SOFTWARE" } as const;
const pagina = { aprovacaoFiscal: "NAO_APROVADA", itens: [gravada, sintetica], proximoCursor: "abc-_1" } as const;
const paginaLida = lista.paginaExecucoesSchema.parse(pagina);

function servidor(status: number, body: unknown) {
  const calls: { url: string; method?: string; body?: unknown }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method, body: init.body });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return calls;
}

// ---- Leitura ----

test("caminho leva ambiente, raiz, PA e limite; o cursor vai intacto e só quando existe", () => {
  assert.equal(lista.listaPath(ESCOPO, undefined), "/v1/conciliacoes?environment=demo&baseCnpj=00ABC456&pa=2026-08&limit=10");
  assert.equal(lista.listaPath(ESCOPO, "abc-_1"), "/v1/conciliacoes?environment=demo&baseCnpj=00ABC456&pa=2026-08&limit=10&cursor=abc-_1");
});

test("a leitura é um GET sem corpo e devolve a página validada", async () => {
  const calls = servidor(200, pagina);
  assert.deepEqual(await lista.fetchExecucoes(ESCOPO, undefined), pagina);
  assert.deepEqual(calls, [{ url: `/api${lista.listaPath(ESCOPO, undefined)}`, method: "GET", body: undefined }]);
});

test("schema recusa aprovação fiscal, tipo de evidência desconhecido e item sem contagens", () => {
  const { contagens: _fora, ...semContagens } = gravada;
  for (const ruim of [{ ...pagina, aprovacaoFiscal: "APROVADA" }, { ...pagina, itens: [{ ...gravada, evidenciaTipo: "REAL" }] },
    { ...pagina, itens: [semContagens] }, { itens: [], proximoCursor: null }]) {
    assert.equal(lista.paginaExecucoesSchema.safeParse(ruim).success, false, JSON.stringify(ruim));
  }
});

// ---- Textos ----

test("linha por tipo de evidência: o corte só aparece nos dados gravados", () => {
  const comum = {
    id: RUN, curto: "0a1b2c3d", registrada: "Registrada em 14/09/2026, 22:31:00",
    contagens: "5 grupos: 1 conciliado, 1 divergente, 0 dentro da tolerância, 0 presentes em um só lado, 2 com cobertura pendente e 1 ambíguo.",
    acao: " a execução 0a1b2c3d, registrada em 14/09/2026, 22:31:00",
  };
  assert.deepEqual(lista.linhaExecucao(gravada), { ...comum, tipo: "Dados gravados", corte: "Corte 14/09/2026, 22:30:00 (horário de Brasília)" });
  assert.deepEqual(lista.linhaExecucao(sintetica), { ...comum, tipo: "Sintética, de software", corte: undefined });
});

test("quantidade na página: singular e plural", () => {
  assert.equal(lista.quantidadeNaPagina(1), "1 execução nesta página");
  assert.equal(lista.quantidadeNaPagina(10), "10 execuções nesta página");
});

test("contagens com um só grupo: 1 grupo, no singular", () => {
  assert.equal(contagensTexto({ ...contagens, grupos: 1, porStatus: { CONCILIADO: 1 } }),
    "1 grupo: 1 conciliado, 0 divergentes, 0 dentro da tolerância e 0 presentes em um só lado.");
  assert.match(contagensTexto({ ...contagens, grupos: 0, porStatus: {} }), /^0 grupos: /);
});

test("cabeçalho sem execução cita a lista", () => {
  assert.equal(runHeader(undefined, initialResults).descricao,
    "Crie uma execução sobre os dados gravados, execute o caso de demonstração A–E ou abra uma execução registrada. "
    + "Abrir uma execução não recalcula nada nem consulta a Receita Federal.");
});

// ---- Escopo digitado ----

test("valida raiz e MM/AAAA: normaliza o que dá e explica o que falta", () => {
  assert.deepEqual(lista.validarEscopo(" 00abc456 ", " 08/2026 "), { scope: ESCOPO });
  assert.deepEqual(lista.validarEscopo("123", "2026-08"),
    { erros: { raiz: "Informe os 8 caracteres da raiz.", pa: "Informe o período como MM/AAAA." } });
  assert.deepEqual(lista.validarEscopo("00ABC456", "13/2026"), { erros: { pa: "Informe o período como MM/AAAA." } });
  assert.deepEqual(lista.validarEscopo("00ABC45*", "08/2026"), { erros: { raiz: "Informe os 8 caracteres da raiz." } });
});

// ---- Erros ----

test("404 e 403 são restrito; cursor recusado volta à primeira página; o resto mantém o erro com o protocolo", () => {
  for (const status of [403, 404]) assert.deepEqual(lista.classificarErro(new ApiError(status, "x")), { kind: "restrito" });
  const cursor = lista.classificarErro(new ApiError(400, "texto do servidor", {}, { code: "CURSOR_INVALID", correlationId: "corr-1" }));
  assert.equal(cursor.kind, "cursor");
  assert.ok(cursor.kind === "cursor");
  assert.equal(cursor.error.message, "O marcador de página não vale para esta lista. Volte à primeira página.");
  assert.deepEqual([cursor.error.status, cursor.error.code, cursor.error.correlationId], [400, "CURSOR_INVALID", "corr-1"]);
  for (const error of [new ApiError(503, "fora"), new ApiError(0, "sem rede"), new ApiError(400, "outro", {}, { code: "INVALID" })]) {
    assert.deepEqual(lista.classificarErro(error), { kind: "erro", error });
  }
});

// ---- Estado por chave (escopo + versão) ----

const A = lista.chaveLista(ESCOPO, 0);
const OUTRO_PA = lista.chaveLista({ ...ESCOPO, pa: "2026-09" }, 0);
const carregar = (chave: string, cursor?: string) => ({ type: "load", chave, cursor }) as const;
const carregada = lista.listaReducer(lista.listaReducer(lista.listaInicial, carregar(A)), { type: "loaded", chave: A, cursor: undefined, page: paginaLida });

test("a chave muda com ambiente, raiz, PA e versão", () => {
  const chaves = [A, OUTRO_PA, lista.chaveLista({ ...ESCOPO, raiz: "00ABC457" }, 0), lista.chaveLista(ESCOPO, 1)];
  assert.equal(new Set(chaves).size, 4);
});

test("reducer ignora resposta de outra chave ou de outro cursor, inclusive a falha", () => {
  const trocado = lista.listaReducer(carregada, carregar(OUTRO_PA));
  assert.deepEqual(trocado, { chave: OUTRO_PA, cursor: undefined, loading: true }, "trocar o escopo descarta a página anterior");
  for (const [chave, cursor] of [[A, undefined], [OUTRO_PA, "abc"], [lista.chaveLista(ESCOPO, 1), undefined]] as const) {
    assert.equal(lista.listaReducer(trocado, { type: "loaded", chave, cursor, page: paginaLida }), trocado);
    assert.equal(lista.listaReducer(trocado, { type: "failed", chave, cursor, error: new ApiError(503, "x") }), trocado);
  }
});

test("na mesma chave, a página fica visível enquanto a próxima carrega; a falha a preserva", () => {
  assert.deepEqual(carregada, { chave: A, cursor: undefined, page: paginaLida, loading: false });
  const proxima = lista.listaReducer(carregada, carregar(A, "abc"));
  assert.deepEqual(proxima, { chave: A, cursor: "abc", page: paginaLida, loading: true, error: undefined });
  const error = new ApiError(503, "x");
  assert.deepEqual(lista.listaReducer(proxima, { type: "failed", chave: A, cursor: "abc", error }), { ...proxima, loading: false, error });
});

test("antes do novo carregamento, a tela já não mostra a página de outra chave", () => {
  assert.equal(lista.listaDe(carregada, A), carregada);
  assert.deepEqual(lista.listaDe(carregada, OUTRO_PA), { loading: true });
});

test("paginação: avança, volta e zera ao trocar escopo ou versão", () => {
  const primeira = lista.primeiraPagina(A);
  assert.deepEqual(primeira, { chave: A, cursor: undefined, anteriores: [] });
  const terceira = lista.proximaPagina(lista.proximaPagina(primeira, "c1"), "c2");
  assert.deepEqual(terceira, { chave: A, cursor: "c2", anteriores: [undefined, "c1"] });
  assert.equal(lista.posicaoDe(terceira, A), terceira);
  for (const chave of [OUTRO_PA, lista.chaveLista(ESCOPO, 1)]) assert.deepEqual(lista.posicaoDe(terceira, chave), lista.primeiraPagina(chave));
  assert.deepEqual(lista.paginaAnterior(lista.paginaAnterior(terceira)), primeira);
});

// ---- Montagem da tela (leitura do fonte; não é teste de renderização) ----

test("a tela monta o painel com os textos aprovados, a marca do item aberto e a atualização após criar", () => {
  const fonte = readFileSync(new URL("../src/pages/runs/index.tsx", import.meta.url), "utf8");
  for (const texto of ["Execuções registradas",
    "Execuções já gravadas na raiz e no PA escolhidos, da mais recente para a mais antiga. Abrir uma delas não recalcula nada.",
    "Nenhuma execução desta lista tem aprovação fiscal.", "Escopo das execuções", "8 caracteres da matriz.",
    "8 caracteres da matriz. Sugestões das empresas cadastradas indisponíveis agora.",
    "Mês e ano, por exemplo 08/2026. Ambiente Demonstração.", "Aplicar escopo", "Carregando as execuções registradas",
    "Nenhuma execução neste escopo", "Não há execução registrada para a raiz", "Confira o escopo ou crie uma execução.",
    "Não foi possível carregar as execuções", "Marcador de página inválido", "Execuções não disponíveis nesta raiz",
    "Confira a raiz ou peça acesso a um administrador.", "Aberta", "Paginação das execuções", "Carregando página…",
    "Abra uma execução registrada, crie uma sobre os dados gravados ou execute o caso A–E. Os resultados aparecem aqui e o endereço da página guarda a execução.",
    "<datalist", "noValidate", 'aria-current={aberta ? "true" : undefined}', "aberta && SELECTED_ITEM", "Execução <span data-ident",
    // Abrir leva só run e escopo; trocar o escopo leva o foco ao título da lista.
    "buildRunSearch({ run: id, scope })", "scopeChanged ? LISTA_HEADING : RESULTS_HEADING"]) {
    assert.ok(fonte.includes(texto), `index.tsx sem ${texto}`);
  }
  // Os dois envios (caso A–E e dados gravados) e "Aplicar escopo" no mesmo escopo recarregam a lista.
  assert.equal(fonte.match(/atualizarLista\(\)/g)?.length, 3);
  assert.doesNotMatch(fonte, /paOptions|Escopo dos resultados|Raízes já usadas|períodos já vistos|<Select/);
});
