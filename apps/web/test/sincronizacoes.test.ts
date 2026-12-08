import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  classifySync, createSync, fetchSync, isBaseCnpj, newIntent, normalizeBaseCnpj, pollSync, retryIntent,
  type SyncIntent, type SyncStatus, statusPath, SYNC_POLL,
} from "../src/lib/sincronizacoes.ts";

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

type Call = { url: string; init: RequestInit };
function record(responses: Array<{ status: number; body: unknown }>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return calls;
}

const keys = (...values: string[]) => { let index = 0; return () => values[index++] ?? `chave-extra-${index}`; };
const intent: SyncIntent = { environment: "demo", baseCnpj: "01SIMRZ0", feed: "DEBITOS", idempotencyKey: "chave-sintetica-1" };

function view(situacao: string, job = "QUEUED", extra: Partial<SyncStatus> = {}): SyncStatus {
  return {
    jobId: "00000000-0000-4000-8000-000000000001", situacao, terminal: false, feed: "DEBITOS", ticket: null,
    etaSeconds: null, etaKnown: false, nextAttemptAt: null, updatedAt: "2026-01-01T00:00:00Z",
    job: { state: job, attempts: 0 }, error: null, simulated: true, correlationId: "corr-sintetico", ...extra,
  };
}

test("POST monta corpo {environment, baseCnpj, feed} e envia a Idempotency-Key da intenção", async () => {
  const calls = record([{ status: 202, body: { jobId: "job-1", situacao: "SOLICITADA", reused: false, correlationId: "c-1" } }]);
  const created = await createSync(intent);
  assert.equal(created.jobId, "job-1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/sincronizacoes");
  assert.equal(calls[0].init.method, "POST");
  const headers = new Headers(calls[0].init.headers);
  assert.equal(headers.get("Idempotency-Key"), "chave-sintetica-1");
  assert.equal(headers.get("Content-Type"), "application/json");
  const body = calls[0].init.body as string;
  assert.deepEqual(JSON.parse(body), { environment: "demo", baseCnpj: "01SIMRZ0", feed: "DEBITOS" });
  // Raiz viaja como texto: zero à esquerda preservado, nunca número.
  assert.match(body, /"baseCnpj":"01SIMRZ0"/);
});

test("GET usa jobId, environment e baseCnpj como texto na query", async () => {
  assert.equal(statusPath("job-1", "demo", "00123456"), "/v1/sincronizacoes/job-1?environment=demo&baseCnpj=00123456");
  assert.equal(statusPath("a/b", "demo", "00123456"), "/v1/sincronizacoes/a%2Fb?environment=demo&baseCnpj=00123456");
  const calls = record([{ status: 200, body: view("PENDENTE") }]);
  const status = await fetchSync("job-1", "demo", "00123456");
  assert.equal(status.situacao, "PENDENTE");
  assert.equal(calls[0].url, "/api/v1/sincronizacoes/job-1?environment=demo&baseCnpj=00123456");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(new Headers(calls[0].init.headers).get("Idempotency-Key"), null);
});

test("raiz é texto de 8 dígitos (SPEC 02D, D11): só remove espaço, sem perder zero à esquerda", () => {
  assert.equal(normalizeBaseCnpj(" 00123456 "), "00123456");
  assert.equal(normalizeBaseCnpj(" 00abc123 "), "00abc123", "sem conversão para maiúsculas");
  assert.equal(isBaseCnpj("00123456"), true);
  assert.equal(isBaseCnpj("99900001"), true);
  assert.equal(isBaseCnpj("0012345"), false);
  assert.equal(isBaseCnpj("00.123.45"), false);
  assert.equal(isBaseCnpj("SIMCICLO"), false, "raiz alfanumérica não abre consulta na Receita");
  assert.equal(isBaseCnpj("00ABC123"), false);
  assert.equal(isBaseCnpj("0012345٦"), false, "dígito Unicode recusado");
  assert.equal(isBaseCnpj("00123456\n"), false);
  assert.equal(typeof normalizeBaseCnpj("00123456"), "string");
});

test("nova intenção gera chave nova; retry do envio reaproveita a mesma chave", () => {
  const next = keys("k-1", "k-2", "k-3");
  const first = newIntent({ baseCnpj: "00123456", feed: "DEBITOS" }, next);
  assert.deepEqual(first, { environment: "demo", baseCnpj: "00123456", feed: "DEBITOS", idempotencyKey: "k-1" });
  // POST não confirmado (rede/5xx): mesma intenção, mesma chave.
  assert.equal(retryIntent(first, "envio", next), first);
  // Job terminou em falha: tentar de novo é nova intenção (a chave antiga devolveria o mesmo job falho).
  const again = retryIntent(first, "execucao", next);
  assert.equal(again.idempotencyKey, "k-2");
  assert.equal(again.baseCnpj, "00123456");
  // Nova submissão do formulário: chave nova mesmo com os mesmos campos.
  assert.equal(newIntent({ baseCnpj: "00123456", feed: "DEBITOS" }, next).idempotencyKey, "k-3");
});

test("chave padrão vem de crypto.randomUUID e difere entre intenções", () => {
  const a = newIntent({ baseCnpj: "00123456", feed: "DEBITOS" });
  const b = newIntent({ baseCnpj: "00123456", feed: "DEBITOS" });
  assert.match(a.idempotencyKey, /^[0-9a-f-]{36}$/);
  assert.notEqual(a.idempotencyKey, b.idempotencyKey);
});

test("retry do envio repete a mesma chave no POST", async () => {
  const calls = record([
    { status: 503, body: { code: "SERVICE_UNAVAILABLE", message: "Indisponível.", correlationId: "c-9", retryable: true } },
    { status: 202, body: { jobId: "job-1", situacao: "SOLICITADA", reused: true, correlationId: "c-10" } },
  ]);
  await assert.rejects(createSync(intent));
  await createSync(retryIntent(intent, "envio"));
  assert.equal(new Headers(calls[0].init.headers).get("Idempotency-Key"), new Headers(calls[1].init.headers).get("Idempotency-Key"));
});

test("classificação: estado desconhecido é andamento, nunca sucesso", () => {
  assert.equal(classifySync(view("SITUACAO_NOVA_DESCONHECIDA", "QUEUED", { terminal: true })).phase, "andamento");
  assert.equal(classifySync(view("SITUACAO_NOVA_DESCONHECIDA", "SUCCEEDED")).phase, "andamento");
  for (const state of ["SOLICITADA", "ABRINDO", "COTA_ESGOTADA", "PENDENTE", "EM_PROCESSAMENTO", "PENDING"]) {
    assert.equal(classifySync(view(state)).phase, "andamento", state);
  }
});

test("classificação: CONCLUIDA só é sucesso com o job SUCCEEDED", () => {
  // O servidor marca CONCLUIDA como terminal, mas o download ainda pode estar na fila.
  assert.equal(classifySync(view("CONCLUIDA", "QUEUED", { terminal: true })).phase, "andamento");
  assert.equal(classifySync(view("CONCLUIDA", "RUNNING", { terminal: true })).phase, "andamento");
  assert.equal(classifySync(view("CONCLUIDA", "SUCCEEDED", { terminal: true })).phase, "sucesso");
  const failed = view("CONCLUIDA", "FAILED", { terminal: true, error: { code: "INTERNAL", message: "Falha sintética.", retryable: false } });
  assert.equal(classifySync(failed).phase, "falha");
});

test("classificação: ERRO, EXPIRADA e job FAILED são falha; ABERTURA_INCERTA é incerta", () => {
  assert.equal(classifySync(view("ERRO", "FAILED", { terminal: true })).phase, "falha");
  assert.equal(classifySync(view("EXPIRADA", "FAILED", { terminal: true })).phase, "falha");
  assert.equal(classifySync(view("SOLICITADA", "FAILED")).phase, "falha");
  assert.equal(classifySync(view("ABERTURA_INCERTA", "FAILED", { terminal: true })).phase, "incerta");
});

test("classificação expõe texto além de cor", () => {
  const status = classifySync(view("EM_PROCESSAMENTO"));
  assert.ok(status.label.length > 0);
  assert.ok(status.description.length > 0);
});

const noSleep = async () => {};

test("polling para no estado terminal e não consulta de novo", async () => {
  const sequence = [view("SOLICITADA"), view("PENDENTE"), view("EM_PROCESSAMENTO"), view("CONCLUIDA", "SUCCEEDED", { terminal: true })];
  let calls = 0;
  const seen: string[] = [];
  const result = await pollSync({
    fetchStatus: async () => sequence[calls++], onUpdate: (item) => seen.push(item.situacao), sleep: noSleep,
    signal: new AbortController().signal,
  });
  assert.equal(result.kind, "terminal");
  assert.equal(calls, 4);
  assert.deepEqual(seen, ["SOLICITADA", "PENDENTE", "EM_PROCESSAMENTO", "CONCLUIDA"]);
});

test("polling usa intervalo fixo entre consultas e respeita o limite de tentativas", async () => {
  const waits: number[] = [];
  let calls = 0;
  const result = await pollSync({
    fetchStatus: async () => { calls += 1; return view("PENDENTE"); }, onUpdate: () => {},
    sleep: async (ms) => { waits.push(ms); }, signal: new AbortController().signal, intervalMs: 1234, maxAttempts: 4,
  });
  assert.equal(result.kind, "limite");
  assert.equal(calls, 4);
  // Espera só entre consultas, sempre com o mesmo intervalo.
  assert.deepEqual(waits, [1234, 1234, 1234]);
  assert.ok(SYNC_POLL.intervalMs > 0 && SYNC_POLL.maxAttempts > 0);
});

test("polling termina em falha sem sinalizar sucesso", async () => {
  const result = await pollSync({
    fetchStatus: async () => view("ERRO", "FAILED", { terminal: true }), onUpdate: () => {}, sleep: noSleep,
    signal: new AbortController().signal,
  });
  assert.equal(result.kind, "terminal");
  assert.equal(result.kind === "terminal" && classifySync(result.status).phase, "falha");
});

test("cancelar (desmontar) interrompe o polling e não dispara nova consulta", async () => {
  const controller = new AbortController();
  let calls = 0;
  const result = await pollSync({
    fetchStatus: async () => { calls += 1; return view("PENDENTE"); }, onUpdate: () => {},
    sleep: async () => { controller.abort(); }, signal: controller.signal, maxAttempts: 10,
  });
  assert.equal(result.kind, "cancelado");
  assert.equal(calls, 1);
});

test("sleep padrão é cancelável", async () => {
  const controller = new AbortController();
  let calls = 0;
  const started = Date.now();
  const pending = pollSync({
    fetchStatus: async () => { calls += 1; return view("PENDENTE"); }, onUpdate: () => {},
    signal: controller.signal, intervalMs: 60_000, maxAttempts: 3,
  });
  setTimeout(() => controller.abort(), 10);
  const result = await pending;
  assert.equal(result.kind, "cancelado");
  assert.equal(calls, 1);
  assert.ok(Date.now() - started < 5_000);
});

test("falha de consulta propaga o erro para a tela oferecer nova tentativa", async () => {
  await assert.rejects(pollSync({
    fetchStatus: async () => { throw new Error("rede"); }, onUpdate: () => {}, sleep: noSleep,
    signal: new AbortController().signal,
  }), /rede/);
});
