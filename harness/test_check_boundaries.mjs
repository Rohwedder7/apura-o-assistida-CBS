// Regressões das fronteiras e ciclos da web e da persistência.
import { spawnSync } from "node:child_process";
import { deepEqual, equal, match, ok } from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { check } from "./check_boundaries.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const mark = "valorSintetico7731";
const base = { "web/src/main.tsx": "", "persistence/src/index.ts": "" };

// Árvore temporária com o tsconfig real de cada stack.
function tree(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "cbs-fronteiras-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const app of ["web", "persistence"]) cpSync(join(root, `apps/${app}/tsconfig.json`), join(dir, `apps/${app}/tsconfig.json`));
  for (const [name, text] of Object.entries({ ...base, ...files })) {
    if (text === null) continue;
    mkdirSync(dirname(join(dir, "apps", name)), { recursive: true });
    writeFileSync(join(dir, "apps", name), text);
  }
  return dir;
}

async function rejects(t, files, expected, debt = []) {
  const messages = await check(tree(t, files), new Set(debt));
  equal(messages.length, expected.length, messages.join("\n"));
  messages.forEach((message, index) => {
    ok(message.includes(expected[index]), message);
    ok(!message.includes(mark), message);
  });
}
const accepts = async (t, files, debt = []) => deepEqual(await check(tree(t, files), new Set(debt)), []);

for (const code of [
  'import { PrismaClient } from "@prisma/client";', 'import type { X } from "@prisma/client/runtime";', 'import "prisma";',
  'import pg from "pg";', 'export * from "pg/lib/x";', 'const x = import("pg");', 'const x = require("pg");', 'let x: import("pg").Client;',
]) {
  test(`web não importa banco: ${code}`, (t) => rejects(t, { "web/src/a.ts": `\n${code}` }, ["Fronteira: apps/web/src/a.ts:2: "]));
}

for (const code of ['import "../test/x";', 'import "../../persistence/src/index";', 'import "@/../test/x";', 'import "test/x";', 'import "@cbs/persistence";']) {
  test(`web não importa fora de src: ${code}`, (t) => rejects(t, { "web/src/a.ts": code, "web/test/x.ts": "export {};" }, ["AGENTS.md"]));
}

for (const call of [
  'fetch("https://example.invalid/x")', "fetch(`https://example.invalid/${x}`)", 'fetch("/apix")', "fetch(`/apix${x}`)", 'fetch("api/x")',
  `fetch(${mark})`, 'fetch("/api" + x)', "fetch()", "window.fetch(x)", "globalThis.fetch(x)", 'window["fetch"](x)', "fetch(new Request(x))",
]) {
  test(`web recusa ${call}`, (t) => rejects(t, { "web/src/a.ts": `const x = "";\n${call};` }, ["apps/web/src/a.ts:2: "]));
}
for (const code of ["new XMLHttpRequest()", 'new WebSocket("/api")', 'new window.EventSource("/api")', 'navigator.sendBeacon("/api")', 'new window["WebSocket"]("/api")']) {
  test(`web recusa ${code}`, (t) => rejects(t, { "web/src/a.ts": code }, ["SPEC 06D"]));
}

for (const code of [
  'import http from "node:http";', 'import "node:https";', 'import "http";', 'import "https";', 'import { request } from "undici";',
  'import axios from "axios";', 'fetch("/api/x");', "globalThis.fetch(x);",
]) {
  test(`persistência recusa ${code}`, (t) => rejects(t, { "persistence/src/a.ts": code }, ["SPEC 06D e ADR 016"]));
}
test("persistência não importa fora de src", (t) =>
  rejects(t, { "persistence/src/a.ts": 'import "../prisma.config.js";', "persistence/prisma.config.ts": "" }, ["apps/persistence/src/a.ts:1: "]));

for (const [name, code] of Object.entries({
  import: 'import "./a.js";', tipo: 'import type { A } from "./a.js";', "tipo em linha": 'import { type A } from "./a.js";',
  "import() de tipo": 'let x: import("./a.js").A;', reexportação: 'export * from "./a.js";', "reexportação de tipo": 'export type { A } from "./a.js";',
  tardio: 'const f = () => import("./a.js");', require: 'const f = () => require("./a.js");', "import = require": 'import a = require("./a.js");',
})) {
  test(`ciclo novo por ${name}`, (t) => rejects(t, { "persistence/src/a.ts": 'import "./b.js";', "persistence/src/b.ts": code }, [
    "Ciclo novo: apps/persistence/src/a.ts -> apps/persistence/src/b.ts", "Ciclo novo: apps/persistence/src/b.ts -> apps/persistence/src/a.ts",
  ]));
}
test("ciclo novo pelo alias da web", (t) =>
  rejects(t, { "web/src/a.ts": 'import "@/lib/b";', "web/src/lib/b.tsx": 'import "../a";' }, ["Ciclo novo: ", "Ciclo novo: "]));

test("dívida fechada por aresta", async (t) => {
  const edge = (a, b) => `apps/persistence/src/${a}.ts -> apps/persistence/src/${b}.ts`;
  const debt = [edge("a", "b"), edge("b", "a")];
  const pair = { "persistence/src/a.ts": 'import "./b.js";', "persistence/src/b.ts": 'import "./a.js";' };
  await accepts(t, pair, debt);
  await rejects(t, { ...pair, "persistence/src/b.ts": 'import "./a.js"; import "./c.js";', "persistence/src/c.ts": 'import "./a.js";' },
    [`Ciclo novo: ${edge("b", "c")}`, `Ciclo novo: ${edge("c", "a")}`], debt);
  await rejects(t, { ...pair, "persistence/src/b.ts": "" }, debt.map((item) => `Dívida resolvida: retire ${item}`), debt);
});

for (const code of [`import(${mark})`, `import(\`./\${${mark}}\`)`, `require(${mark})`]) {
  test(`dinâmico não literal: ${code}`, (t) => rejects(t, { "web/src/a.ts": code }, ["dinâmico"]));
}
for (const code of ['import "./nada";', 'import "@/nada";', 'import "./nada.css";', 'import "./main.js?raw";']) {
  test(`import interno que não resolve: ${code}`, (t) => rejects(t, { "web/src/a.ts": code }, ["não resolve"]));
}
test("extensão não analisada", async (t) => {
  await rejects(t, { "web/src/a.js": "" }, ["apps/web/src/a.js"]);
  await rejects(t, { "web/src/a.vue": "" }, ["apps/web/src/a.vue"]);
  await rejects(t, { "persistence/src/a.css": "" }, ["apps/persistence/src/a.css"]);
});
test("stack sem arquivos", (t) => rejects(t, { "web/src/main.tsx": null }, ["apps/web/src"]));

test("árvore válida", (t) => accepts(t, {
  "web/src/main.tsx": 'import "./index.css"; import "@/index.css"; import { a } from "@/lib/a"; import React from "react"; const P = () => import("@/pages/p"); export const x = <p>import pg</p>;',
  "web/src/index.css": "", "web/src/pages/p.tsx": "",
  "web/src/lib/a.ts": [
    '// import "pg"; fetch("https://example.invalid")', "const s = 'import \"@prisma/client\"; new WebSocket()';", 'const path = "/x";',
    "fetch(`/api${path}`); fetch('/api'); fetch('/api/x'); window.fetch(`/api/x/${path}`); fetch(`/api/y`);", "export const a = s;",
  ].join("\n"),
  "persistence/src/index.ts": 'import type { Prisma } from "./generated/client.js"; import "./b.js"; import "node:crypto"; import "fastify"; import "@prisma/adapter-pg";',
  "persistence/src/b.ts": '/* import "axios"; */ export const s = "node:http fetch(x)";',
}));
test("conteúdo de generated não é analisado", (t) =>
  accepts(t, { "persistence/src/generated/client.ts": 'import "axios";', "persistence/src/a.ts": 'import "./generated/client.js";' }));

function run(dir) {
  cpSync(join(root, "harness/check_boundaries.mjs"), join(dir, "harness/check_boundaries.mjs"));
  return spawnSync(process.execPath, [join(dir, "harness/check_boundaries.mjs")], { encoding: "utf8" });
}
test("repositório real aprovado com a dívida atual", async () => {
  deepEqual(await check(root), []);
  const result = spawnSync(process.execPath, [join(root, "harness/check_boundaries.mjs")], { encoding: "utf8" });
  equal(result.status, 0, result.stderr);
  match(result.stdout, /web: \d+ módulos, \d+ arestas, 0 em dívida/);
  match(result.stdout, /persistence: \d+ módulos, \d+ arestas, 4 em dívida/);
});
test("sem typescript sai com 2", (t) => {
  const result = run(tree(t, {}));
  equal(result.status, 2);
  match(result.stderr, /^Bloqueio técnico: typescript ausente; rode npm ci\n$/);
});
test("violação sai com 1; sintaxe e tsconfig inválidos saem com 2", (t) => {
  for (const [files, status] of [
    [{ "web/src/a.ts": 'import "pg";' }, 1], [{ "web/src/a.ts": `const ${mark} = ;` }, 2], [{ "web/tsconfig.json": `{ ${mark}` }, 2],
  ]) {
    const dir = tree(t, files);
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "junction");
    const result = run(dir);
    equal(result.status, status, result.stderr);
    match(result.stderr, status === 1 ? /^Fronteira: apps\/web\/src\/a\.ts:1: /m : /^Bloqueio técnico: apps\/web\//);
    ok(!(result.stdout + result.stderr).includes(mark));
  }
});
