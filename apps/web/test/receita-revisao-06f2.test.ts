import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  type AmbienteReal, pinAmbientes, queriesFor, RFB_CONFIG_CHANGED, staleRefresh, syncDraft,
} from "../src/lib/receita.ts";

// Revisão da 06F-2: regressões dos achados 1 a 5 (dados sintéticos).
const SRC = new URL("../src/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, SRC), "utf8");

test("1 · rascunho de caminhos: campo não editado acompanha o servidor; o digitado é preservado", () => {
  const base = { caminhoApi: "/a/v2", caminhoToken: "/token" };
  const server = { caminhoApi: "/a/v3", caminhoToken: "/token-novo" };
  // Nada digitado: após recarregar, os dois campos passam a ser os do outro admin (antes revertia ao salvar).
  assert.deepEqual(syncDraft(base, base, server), server);
  // Só a API digitada: ela fica; o token segue o servidor.
  assert.deepEqual(syncDraft({ caminhoApi: "/meu", caminhoToken: "/token" }, base, server), { caminhoApi: "/meu", caminhoToken: "/token-novo" });
  // Servidor igual à base: devolve o mesmo objeto (sem render extra).
  const draft = { caminhoApi: "/meu", caminhoToken: "/x" };
  assert.equal(syncDraft(draft, base, base), draft);
});

test("2 · ordem dos painéis de credencial fica fixa depois que o ambiente é conhecido (por empresa)", () => {
  assert.equal(pinAmbientes(undefined, "emp-1", undefined), undefined);
  const first = pinAmbientes(undefined, "emp-1", "producao");
  assert.deepEqual(first, { company: "emp-1", order: ["producao", "homologacao"] });
  // AMBIENTE_ALTERADO: o ativo vira QAS, mas a ordem não muda (o <dialog> aberto não é movido no DOM).
  assert.equal(pinAmbientes(first, "emp-1", "homologacao"), first);
  assert.equal(pinAmbientes(first, "emp-1", null), first);
  // Outra empresa: fixa de novo pelo ambiente vigente.
  assert.deepEqual(pinAmbientes(first, "emp-2", "homologacao"), { company: "emp-2", order: ["homologacao", "producao"] });
  assert.doesNotMatch(read("pages/settings/api-keys.tsx"), /\border-\d|style=\{\{\s*order/);
});

test("3 · consultas carregadas em um ambiente não aparecem rotuladas como o outro", () => {
  const page = { itens: [], proximo: null, correlationId: "c-1" };
  const loaded = { ambiente: "homologacao" as AmbienteReal, page };
  assert.equal(queriesFor(loaded, "homologacao"), page);
  assert.equal(queriesFor(loaded, "producao"), undefined);
  assert.equal(queriesFor(undefined, "producao"), undefined);
  assert.equal(queriesFor(loaded, null), undefined);
  const source = read("pages/receita/index.tsx");
  assert.match(source, /listQueriesFor\(company\.id, ambiente!?, signal\), \[company\.id, ambiente\]/);
  assert.doesNotMatch(source, /<CompanyArea key=\{[^}]*ambiente/); // sem remontar a área na troca
});

test("4 · selo relê ao navegar e quando um 409 ou a recarga mostram configuração nova", () => {
  const target = new EventTarget();
  const previous = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = target;
  try {
    let retried = 0; let notified = 0;
    target.addEventListener(RFB_CONFIG_CHANGED, () => { notified += 1; });
    staleRefresh(() => { retried += 1; })();
    assert.equal(retried, 1);
    assert.equal(notified, 1);
  } finally { (globalThis as { window?: unknown }).window = previous; }
  assert.match(read("components/shell/rfb-badge.tsx"), /fetchStatus\(signal\), \[tick, path\]/);
  assert.match(read("pages/settings/api-keys.tsx"), /onStale=\{staleRefresh\(status\.retry\)\}/);
  assert.match(read("pages/receita/index.tsx"), /onStale=\{staleRefresh\(/);
  assert.match(read("pages/settings/receita.tsx"), /const reload = \(\) => \{[^}]*notifyRfbConfigChanged\(\)/);
});

test("5 · revogar host: foco inicial em Cancelar e Cancelar devolve o foco ao botão da linha", () => {
  const source = read("pages/settings/receita.tsx");
  assert.doesNotMatch(source, /variant="destructive"[^>]*autoFocus/);
  assert.match(source, /variant="ghost" size="sm" autoFocus[^>]*onClick=\{cancel\}>Cancelar/);
  assert.match(source, /trigger\.current\?\.focus\(\)/);
});

test("revisão · confirmação digitada sugere maiúsculas no teclado virtual", () => {
  assert.match(read("components/confirm-root-dialog.tsx"), /autoCapitalize="characters"/);
});
