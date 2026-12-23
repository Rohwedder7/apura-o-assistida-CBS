// SPEC 06H: período acima do teto da leitura (RELATORIO_ACIMA_DO_TETO): título próprio, mensagem do servidor e nenhum
// "Tentar novamente" (repetir não resolve). Dados sintéticos.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ApiError, repetirResolve } from "../src/lib/api.ts";
import { ACIMA_DO_TETO_TITULO, erroRelatorio } from "../src/lib/relatorios.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const teto = new ApiError(422, "Mensagem do servidor", {}, { code: "RELATORIO_ACIMA_DO_TETO", correlationId: "corr-1", retryable: false });

test("acima do teto troca o título e mantém a mensagem e o protocolo do servidor", () => {
  assert.deepEqual(erroRelatorio(teto, "Não foi possível carregar"), { title: ACIMA_DO_TETO_TITULO, error: teto });
});

test("acima do teto não oferece nova tentativa; os demais erros continuam oferecendo", () => {
  assert.equal(repetirResolve(teto), false);
  assert.equal(repetirResolve(new ApiError(503, "x", {}, { code: "SERVICE_UNAVAILABLE", retryable: true })), true);
  assert.equal(repetirResolve(new ApiError(0, "x")), true);
  assert.equal(repetirResolve("texto"), true);
  assert.match(read("../src/components/states.tsx"), /onRetry && repetirResolve\(error\)/);
});

test("detalhe e dashboards usam o mesmo título", () => {
  assert.match(read("../src/pages/reports/detail.tsx"), /erroRelatorio\(error, "Não foi possível carregar o detalhe"\)/);
  assert.match(read("../src/pages/reports/creditos.tsx"), /export function Estado[\s\S]{0,900}erroRelatorio\(error, title\)/);
});
