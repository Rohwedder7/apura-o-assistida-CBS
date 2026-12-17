import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { ApiError } from "../src/lib/api.ts";
import { PENDING } from "../src/lib/capabilities.ts";
import {
  ambienteInicial, backfillSchema, bloqueioRecarga, desvioLabel, fraseSituacao, escopoDe, faseHistorico, fetchStatusHistorico, raizValida,
  recarregarHistorico, resumoRecarga, situacaoDoEscopo, statusHistoricoSchema, statusUrl, totalDesvios,
} from "../src/lib/historico-rfb.ts";
import { can } from "../src/lib/permissions.ts";

// SPEC 02H · painel do histórico tipado em /receita (dados sintéticos; nenhum NI, tíquete ou valor).
const SRC = new URL("../src/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, SRC), "utf8");
const LOTE_A = "11111111-1111-4111-8111-111111111111";
const LOTE_B = "22222222-2222-4222-8222-222222222222";
const JOB = "33333333-3333-4333-8333-333333333333";
const zeros = { QUEUED: 0, RUNNING: 0, SUCCEEDED: 0, FAILED: 0 };
const status = (over: Record<string, unknown> = {}) => ({
  pendentes: { total: 2, loteIds: [LOTE_A, LOTE_B] },
  concluidos: { INGESTAO: 3, BACKFILL: 1, REPROCESSAMENTO: 0 },
  jobs: { RFB_BACKFILL: { ...zeros, SUCCEEDED: 1 }, RFB_REPROCESS: zeros },
  drift: [{ etapa: "BACKFILL", codigo: "BRUTO_AUSENTE", total: 1 }, { etapa: "INGESTAO", codigo: "ARQUIVO_SCHEMA_INCOMPATIVEL", total: 2 }],
  paridade: { conferidos: 4, divergentes: 0, loteIds: [] },
  ...over,
});
const parse = (over: Record<string, unknown> = {}) => statusHistoricoSchema.parse(status(over));

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
function stubFetch(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  const calls: { url: string; method?: string; body?: string; credentials?: string }[] = [];
  globalThis.fetch = (async (input: string, request: RequestInit = {}) => {
    calls.push({ url: String(input), method: request.method, body: request.body as string | undefined, credentials: request.credentials });
    return new Response(JSON.stringify(body), { status: init.status ?? 200, headers: { "Content-Type": "application/json", ...init.headers } });
  }) as typeof fetch;
  return calls;
}

test("URL do status: só /api na mesma origem, ambiente e raiz como texto (zero à esquerda preservado)", async () => {
  assert.equal(statusUrl("demo", "00123456"), "/v1/historico-rfb/status?environment=demo&baseCnpj=00123456");
  const calls = stubFetch(status());
  const lida = await fetchStatusHistorico("homologacao", "00123456");
  assert.equal(calls[0].url, "/api/v1/historico-rfb/status?environment=homologacao&baseCnpj=00123456");
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].credentials, "same-origin");
  assert.equal(lida.pendentes.total, 2);
});

test("recarga: POST /backfill com {environment, baseCnpj} e nada mais", async () => {
  const calls = stubFetch({ jobs: [{ jobId: JOB, loteId: LOTE_A, criado: true }], restantes: false }, { status: 202 });
  const resultado = await recarregarHistorico("demo", "00123456");
  assert.equal(calls[0].url, "/api/v1/historico-rfb/backfill");
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(JSON.parse(calls[0].body!), { environment: "demo", baseCnpj: "00123456" });
  assert.equal(resumoRecarga(resultado).http, 202);
});

test("schemas estritos alinhados à API: campo a mais, a menos, ID fora de UUID ou etapa desconhecida são recusados", () => {
  assert.ok(statusHistoricoSchema.safeParse(status()).success);
  assert.equal(statusHistoricoSchema.safeParse({ ...status(), valor: "10.00" }).success, false);
  assert.equal(statusHistoricoSchema.safeParse(status({ pendentes: { total: 1, loteIds: [LOTE_A], ni: "00123456" } })).success, false);
  assert.equal(statusHistoricoSchema.safeParse(status({ concluidos: { INGESTAO: 1, BACKFILL: 0 } })).success, false);
  assert.equal(statusHistoricoSchema.safeParse(status({ pendentes: { total: 1, loteIds: ["lote-1"] } })).success, false);
  assert.equal(statusHistoricoSchema.safeParse(status({ drift: [{ etapa: "OUTRA", codigo: "X", total: 1 }] })).success, false);
  assert.equal(statusHistoricoSchema.safeParse(status({ paridade: { conferidos: -1, divergentes: 0, loteIds: [] } })).success, false);
  assert.equal(statusHistoricoSchema.safeParse(status({ pendentes: { total: 101, loteIds: Array(101).fill(LOTE_A) } })).success, false);
  const jobs = { ...status().jobs, RFB_BACKFILL: { ...zeros, CANCELLED: 0 } };
  assert.equal(statusHistoricoSchema.safeParse(status({ jobs })).success, false);
  assert.equal(backfillSchema.safeParse({ jobs: [], restantes: false, ticket: "x" }).success, false);
  assert.equal(backfillSchema.safeParse({ jobs: [{ jobId: JOB, loteId: LOTE_A, criado: true, rawRef: "x" }], restantes: false }).success, false);
});

test("resposta fora do contrato vira erro, nunca tela com dado adivinhado", async () => {
  stubFetch({ ...status(), extra: 1 });
  await assert.rejects(fetchStatusHistorico("demo", "00123456"), (error: unknown) =>
    error instanceof ApiError && error.message === "Resposta inesperada do servidor.");
});

test("403 e erro chegam com status e protocolo (correlationId) para o painel", async () => {
  stubFetch({ code: "FORBIDDEN", message: "Acesso negado.", correlationId: "corr-02h", retryable: false }, { status: 403 });
  await assert.rejects(fetchStatusHistorico("demo", "00123456"), (error: unknown) =>
    error instanceof ApiError && error.status === 403 && error.correlationId === "corr-02h");
  stubFetch({ code: "SERVICE_UNAVAILABLE", message: "Serviço indisponível.", correlationId: "corr-503", retryable: true }, { status: 503 });
  await assert.rejects(recarregarHistorico("demo", "00123456"), (error: unknown) =>
    error instanceof ApiError && error.status === 503 && error.correlationId === "corr-503");
});

test("fases: andamento vence; sem pendência = nada a recarregar", () => {
  assert.equal(faseHistorico(parse()), "pendente");
  assert.equal(faseHistorico(parse({ pendentes: { total: 0, loteIds: [] } })), "vazio");
  const fila = { RFB_BACKFILL: { ...zeros, QUEUED: 1 }, RFB_REPROCESS: zeros };
  assert.equal(faseHistorico(parse({ jobs: fila })), "andamento");
  assert.equal(faseHistorico(parse({ jobs: { RFB_BACKFILL: { ...zeros, RUNNING: 1 }, RFB_REPROCESS: zeros } })), "andamento");
  // Reprocessamento rodando não bloqueia a recarga (outro tipo de tarefa).
  assert.equal(faseHistorico(parse({ jobs: { RFB_BACKFILL: zeros, RFB_REPROCESS: { ...zeros, RUNNING: 1 } } })), "pendente");
});

test("bloqueio do botão sempre com motivo em texto", () => {
  assert.equal(bloqueioRecarga(parse(), false), undefined);
  assert.match(bloqueioRecarga(parse(), true)!, /Enviando/);
  assert.match(bloqueioRecarga(undefined, false)!, /Aguardando/);
  assert.match(bloqueioRecarga(parse({ pendentes: { total: 0, loteIds: [] } }), false)!, /^Nada a recarregar/);
});

test("frase da situação distingue ambiente sem arquivo de ambiente já completo", () => {
  const vazio = { pendentes: { total: 0, loteIds: [] } };
  assert.equal(fraseSituacao(parse({ ...vazio, concluidos: { INGESTAO: 0, BACKFILL: 0, REPROCESSAMENTO: 0 } })),
    "Nenhum arquivo importado neste ambiente para esta matriz.");
  assert.equal(fraseSituacao(parse(vazio)), "Os 4 arquivos importados já têm histórico.");
  assert.equal(fraseSituacao(parse({ ...vazio, concluidos: { INGESTAO: 0, BACKFILL: 1, REPROCESSAMENTO: 0 } })), "O arquivo importado já tem histórico.");
  assert.equal(fraseSituacao(parse()), "2 arquivos importados ainda não têm histórico.");
  assert.match(fraseSituacao(parse({ jobs: { RFB_BACKFILL: { ...zeros, RUNNING: 1 }, RFB_REPROCESS: zeros } })), /15 s/);
  assert.match(bloqueioRecarga(parse({ jobs: { RFB_BACKFILL: { ...zeros, QUEUED: 2 }, RFB_REPROCESS: zeros } }), false)!, /em andamento/);
});

test("resultado da recarga: 202 se criou tarefa, 200 se todas já existiam ou não havia nada (regra da API)", () => {
  const criada = { jobId: JOB, loteId: LOTE_A, criado: true };
  const existente = { jobId: JOB, loteId: LOTE_B, criado: false };
  assert.deepEqual(resumoRecarga({ jobs: [criada], restantes: false }),
    { http: 202, texto: "Recarga registrada: 1 arquivo na fila do processamento. O resultado aparece na situação acima; arquivo ausente ou adulterado entra em Pendências." });
  assert.equal(resumoRecarga({ jobs: [criada, existente], restantes: true }).texto,
    "Recarga registrada: 1 arquivo na fila do processamento. 1 já estava na fila. Ainda há arquivos além deste lote; peça a recarga de novo quando este terminar. O resultado aparece na situação acima; arquivo ausente ou adulterado entra em Pendências.");
  assert.deepEqual(resumoRecarga({ jobs: [existente, existente], restantes: false }),
    { http: 200, texto: "Nada novo: 2 arquivos já estavam na fila de recarga." });
  assert.deepEqual(resumoRecarga({ jobs: [], restantes: false }), { http: 200, texto: "Nada a recarregar: todos os arquivos já têm histórico." });
});

test("situação de outro escopo nunca aparece como a do escopo atual", () => {
  const lida = { escopo: escopoDe("demo", "00123456"), lida: parse() };
  assert.equal(situacaoDoEscopo(lida, "demo", "00123456"), lida.lida);
  assert.equal(situacaoDoEscopo(lida, "homologacao", "00123456"), undefined);
  assert.equal(situacaoDoEscopo(lida, "demo", "00999999"), undefined);
  assert.equal(situacaoDoEscopo(undefined, "demo", "00123456"), undefined);
});

test("raiz, ambiente inicial, desvios e rótulos", () => {
  assert.ok(raizValida("00123456") && raizValida("AB12CD34"));
  assert.equal(raizValida("1234"), false);
  assert.equal(raizValida("ab12cd34"), false);
  assert.equal(ambienteInicial("producao"), "producao");
  assert.equal(ambienteInicial(null), "demo");
  assert.equal(totalDesvios(parse()), 3);
  assert.match(desvioLabel("BRUTO_AUSENTE"), /não encontrado/);
  assert.match(desvioLabel("HASH_DIVERGENTE"), /adulteração/);
  assert.equal(desvioLabel("CODIGO_NOVO_X"), "CODIGO_NOVO_X");
});

test("só ADMIN: capacidade própria; o OPERADOR não vê o painel", () => {
  assert.equal(can("ADMIN", "rfbHistory.manage"), true);
  assert.equal(can("OPERADOR", "rfbHistory.manage"), false);
  const painel = read("pages/receita/historico.tsx");
  assert.match(painel, /can\(session\.user\.role, "rfbHistory\.manage"\)/);
  assert.match(painel, /status === 403/);
});

test("painel: confirmação pela raiz, Receita não contatada, pendência explicada e reprocessamento como lacuna honesta", () => {
  const painel = read("pages/receita/historico.tsx");
  assert.match(painel, /<ConfirmRootDialog/);
  assert.match(painel, /A Receita não é contatada/);
  assert.match(painel, /Arquivo ausente ou\s+adulterado não é recarregado/);
  assert.match(painel, /<CapabilityNotice id="reprocessamento"/);
  assert.doesNotMatch(painel, /reprocessamentos/); // sem ação de reprocessar inventada (status não lista elegíveis)
  assert.doesNotMatch(painel, /fetch\(|https?:\/\//);
  assert.ok(PENDING.reprocessamento.text.includes("SPEC 02H"));
  assert.match(read("pages/receita/index.tsx"), /<HistoricoPanel raiz=\{root\}/);
});
