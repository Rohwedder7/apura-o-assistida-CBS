import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import {
  auditoriaDe, auditoriaSchema, cronologica, duracaoText, fetchAuditoria, httpText, MOTIVO_LABEL, MOTIVOS, motivoLabel,
  NOTA_LEGADO, podeAtualizar, toggleLabel,
} from "../src/lib/receita-auditoria.ts";
import { eventoSchema } from "../src/lib/receita-monitoramento.ts";
import { classifyTest } from "../src/lib/receita.ts";

// SPEC 06G · trilha de auditoria da consulta (dados sintéticos).
const SRC = new URL("../src/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, SRC), "utf8");
const JOB = "00000000-0000-4000-8000-0000000006a1";
const EMPRESA = "00000000-0000-4000-8000-00000000e001";

const evento = (extra: Record<string, unknown> = {}) => ({
  id: 1, ocorridoEm: "2026-12-16T12:00:00Z", origem: "worker", tipo: "CONSULTA_ESTADO", codigo: "ABERTURA_INCERTA",
  resultado: "FALHA", duracaoMs: null, httpStatus: 500, motivo: "HTTP_INESPERADO", versaoConfig: 1,
  correlationId: "corr-06g-1", atorId: null, associacao: "CONSULTA", ...extra,
});
const corpo = (extra: Record<string, unknown> = {}) => ({
  jobId: JOB, ambiente: "homologacao", feed: "DEBITOS", situacao: "ABERTURA_INCERTA", tentativas: 1,
  correlationId: "corr-06g-1", solicitadaEm: "2026-12-16T11:59:00Z", truncado: false, correlationIdRequisicao: "req-1",
  eventos: [evento()], ...extra,
});

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test("HTTP e motivo em texto; sem status = HTTP não registrado", () => {
  assert.equal(httpText(500), "HTTP 500");
  assert.equal(httpText(null), "HTTP não registrado");
  assert.equal(motivoLabel(null), null);
  assert.equal(motivoLabel("OBJETO_HTTP"), "Armazenamento do arquivo recusou");
  assert.deepEqual(Object.keys(MOTIVO_LABEL), [...MOTIVOS], "um rótulo pt-BR por motivo, na ordem do servidor");
  assert.deepEqual([...MOTIVOS], ["TIMEOUT", "TRANSPORTE", "RESPOSTA_INVALIDA", "HTTP_INESPERADO", "SEM_TIQUETE",
    "SITUACAO_DESCONHECIDA", "TICKET_CONFLICT", "REIVINDICADA", "OBJETO_HTTP"]);
  assert.equal(NOTA_LEGADO, "Consultas anteriores a esta atualização não têm o código HTTP registrado.");
});

test("duração legível", () => {
  assert.equal(duracaoText(null), null);
  assert.equal(duracaoText(850), "850 ms");
  assert.equal(duracaoText(12_400), "12 s");
  assert.equal(duracaoText(185_000), "3 min 5 s");
  assert.equal(duracaoText(120_000), "2 min");
});

test("schema: status fora de 100..599, motivo fora da lista e associação desconhecida são recusados", () => {
  assert.ok(auditoriaSchema.safeParse(corpo()).success);
  assert.ok(auditoriaSchema.safeParse(corpo({ eventos: [evento({ httpStatus: null, motivo: null })] })).success);
  for (const bad of [{ httpStatus: 99 }, { httpStatus: 600 }, { httpStatus: "500" }, { motivo: "OUTRO" },
    { associacao: "OUTRA" }]) {
    assert.equal(auditoriaSchema.safeParse(corpo({ eventos: [evento(bad)] })).success, false, JSON.stringify(bad));
  }
  assert.equal(auditoriaSchema.safeParse(corpo({ ambiente: "demo" })).success, false);
});

test("guarda da resposta: só a trilha desta consulta e desta empresa", () => {
  const loaded = { jobId: JOB, companyId: EMPRESA, lidoEm: "2026-12-16T12:01:00Z", data: auditoriaSchema.parse(corpo()) };
  assert.equal(auditoriaDe(loaded, JOB, EMPRESA), loaded);
  assert.equal(auditoriaDe(loaded, JOB, "outra"), undefined);
  assert.equal(auditoriaDe(loaded, "outro-job", EMPRESA), undefined);
  assert.equal(auditoriaDe({ ...loaded, data: { ...loaded.data, jobId: "outro" } }, JOB, EMPRESA), undefined);
  assert.equal(auditoriaDe(undefined, JOB, EMPRESA), undefined);
});

test("ordem cronológica por id, sem confiar na resposta", () => {
  const eventos = auditoriaSchema.parse(corpo({ eventos: [evento({ id: 3 }), evento({ id: 1 }), evento({ id: 2 })] })).eventos;
  assert.deepEqual(cronologica(eventos).map((item) => item.id), [1, 2, 3]);
  assert.deepEqual(eventos.map((item) => item.id), [3, 1, 2], "não altera a lista recebida");
});

test("botão e atualização", () => {
  assert.equal(toggleLabel(false), "Ver trilha de auditoria");
  assert.equal(toggleLabel(true), "Ocultar trilha");
  assert.equal(podeAtualizar(true), false);
  assert.equal(podeAtualizar(false), true);
});

test("fetch usa /api na mesma origem com jobId e empresa codificados e marca a resposta", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify(corpo()), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const loaded = await fetchAuditoria(EMPRESA, JOB);
  assert.deepEqual(urls, [`/api/v1/rfb/consultas/${JOB}/auditoria?companyId=${EMPRESA}`]);
  assert.equal(loaded.jobId, JOB);
  assert.equal(loaded.companyId, EMPRESA);
  assert.ok(!Number.isNaN(Date.parse(loaded.lidoEm)));
});

test("linha do tempo: evento sem httpStatus/motivo (persistência anterior) continua válido com nulos", () => {
  const base = { id: 1, ocorridoEm: "2026-12-16T12:00:00Z", correlationId: "c-1", tipo: "CONSULTA_ESTADO",
    ambiente: "homologacao", codigo: "OPENED", resultado: "SUCESSO" };
  const parsed = eventoSchema.parse(base);
  assert.equal(parsed.httpStatus, null);
  assert.equal(parsed.motivo, null);
  assert.equal(eventoSchema.parse({ ...base, httpStatus: 201 }).httpStatus, 201);
  assert.equal(eventoSchema.safeParse({ ...base, httpStatus: 42 }).success, false);
});

test("teste de conexão mostra o HTTP no OK quando houve pedido de token", () => {
  const base = { testeId: "t", estado: "OK" as const, codigo: "OK", mensagem: null, erroOauth: null,
    criadoEm: "2026-12-16T12:00:00Z", em: null };
  assert.match(classifyTest({ ...base, httpStatus: 200 }).description, /\(HTTP 200\)\.$/);
  assert.doesNotMatch(classifyTest({ ...base, httpStatus: null }).description, /HTTP/);
});

test("fonte: botão com aria-expanded/controls, região inline sem diálogo, sem polling, componente compartilhado", () => {
  const index = read("pages/receita/index.tsx");
  assert.match(index, /aria-expanded=\{trail\} aria-controls=\{trailId\}/);
  assert.match(index, /variant="outline" size="sm"/);
  const trail = read("pages/receita/auditoria.tsx");
  assert.match(trail, /border-t border-regua/);
  assert.doesNotMatch(trail, /<dialog|Dialog|<Card|<Panel|setTimeout|setInterval|POLL_MS/);
  assert.match(trail, /aria-disabled=\{trail\.loading \|\| undefined\}/);
  assert.match(trail, /auditoriaDe\(/);
  assert.match(trail, /<ol /);
  assert.match(trail, /font-mono break-all/);
  assert.match(trail, /Associado pelo protocolo/);
  assert.match(trail, /NOTA_LEGADO/);
  const timeline = read("pages/settings/receita-monitoramento.tsx");
  assert.match(timeline, /<HttpEvento /);
  assert.match(timeline, /<ResultadoEvento /);
  assert.doesNotMatch(timeline, /RESULTADO_ICON/, "ícone do resultado só em components/rfb-evento.tsx");
  for (const source of [index, trail, read("components/rfb-evento.tsx"), read("lib/receita-auditoria.ts")]) {
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/, "sem hex");
  }
});
