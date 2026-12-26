// Fronteiras e ciclos de importação da web e da persistência. A API fica em check_boundaries.py.
// Só enxerga imports diretos. As mensagens trazem arquivo, linha e regra, nunca trecho de código.
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const GUIDE = "harness/README.md";
const STACKS = {
  web: {
    packages: ["@prisma", "prisma", "pg"], packageRule: "o navegador não acessa o banco (AGENTS.md)",
    styles: true, generated: false,
  },
  persistence: {
    packages: ["http", "https", "undici", "axios"], packageRule: "a persistência não faz chamadas HTTP (SPEC 06D e ADR 016)",
    styles: false, generated: true,
  },
};
const NETWORK = new Set(["XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon"]);
const GLOBALS = new Set(["window", "globalThis", "self"]);
// Dívida fechada por aresta: não acrescente; retire quando o ciclo for desfeito.
const edgeOf = (from, to) => `apps/persistence/src/${from}.ts -> apps/persistence/src/${to}.ts`;
const DEBT = new Set([edgeOf("batches", "jobs"), edgeOf("jobs", "batches"), edgeOf("jobs", "rfbConfig"), edgeOf("rfbConfig", "jobs")]);

class Blocked extends Error {}

async function loadTypeScript() {
  try {
    return (await import("typescript")).default;
  } catch {
    throw new Blocked("typescript ausente; rode npm ci");
  }
}

function listFiles(src) {
  if (!existsSync(src)) return [];
  return readdirSync(src, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory() && entry.name !== ".DS_Store")
    .map((entry) => join(entry.parentPath, entry.name)).sort();
}

function compilerOptions(ts, path, label) {
  const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} };
  const config = ts.getParsedCommandLineOfConfigFile(path, {}, host);
  const NO_INPUTS = 18003;
  if (!config || config.errors.some((error) => error.code !== NO_INPUTS)) throw new Blocked(`${label} ausente ou inválido`);
  return config.options;
}

// CSS não é módulo TypeScript: a sonda deixa o resolvedor do tsconfig, com seus aliases, achar o arquivo.
function resolver(ts, options) {
  const host = { ...ts.sys, fileExists: (path) => ts.sys.fileExists(path) || (path.endsWith(".css.ts") && ts.sys.fileExists(path.slice(0, -3))) };
  return (specifier, file) => {
    const found = ts.resolveModuleName(specifier, file, options, host, undefined, undefined, ts.ModuleKind.ESNext).resolvedModule;
    return found && { external: Boolean(found.isExternalLibraryImport), path: found.resolvedFileName.replace(/\.css\.ts$/, ".css") };
  };
}

function* readReferences(ts, source) {
  const pending = [source];
  while (pending.length) {
    const node = pending.pop();
    let target;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) target = node.moduleSpecifier;
    else if (ts.isExternalModuleReference(node)) target = node.expression;
    else if (ts.isImportTypeNode(node)) target = ts.isLiteralTypeNode(node.argument) ? node.argument.literal : node.argument;
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      target = node.arguments[0] ?? node;
    }
    if (target) yield { node, specifier: ts.isStringLiteralLike(target) ? target.text : null };
    ts.forEachChild(node, (child) => { pending.push(child); });
  }
}

function globalName(ts, node) {
  if (ts.isIdentifier(node)) return node.text;
  if (!(ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))) return "";
  if (!ts.isIdentifier(node.expression) || !GLOBALS.has(node.expression.text)) return "";
  const name = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
  return ts.isStringLiteralLike(name) || ts.isIdentifier(name) && ts.isPropertyAccessExpression(node) ? name.text : "";
}

function sameOrigin(ts, target) {
  if (!target) return false;
  if (ts.isStringLiteralLike(target)) return /^\/api(?:\/|$)/.test(target.text);
  return ts.isTemplateExpression(target) && /^\/api(?:\/|$)/.test(target.head.text);
}

function* readNetwork(ts, source, stack) {
  const pending = [source];
  while (pending.length) {
    const node = pending.pop();
    if (ts.isCallExpression(node) && globalName(ts, node.expression) === "fetch") {
      if (stack === "persistence") yield { node, rule: STACKS.persistence.packageRule };
      else if (!sameOrigin(ts, node.arguments[0])) yield { node, rule: "fetch só com caminho literal em /api (AGENTS.md e SPEC 06D)" };
    } else if (stack === "web" && NETWORK.has(ts.isElementAccessExpression(node) || ts.isIdentifier(node) ? globalName(ts, node) : "")) {
      yield { node, rule: "o navegador só usa fetch em /api (AGENTS.md e SPEC 06D)" };
    }
    ts.forEachChild(node, (child) => { pending.push(child); });
  }
}

// Arestas dentro de um ciclo: o destino alcança a origem.
function cyclic(edges) {
  const graph = new Map();
  for (const [from, to] of edges.values()) graph.set(from, [...(graph.get(from) ?? []), to]);
  const reach = (start) => {
    const seen = new Set([start]);
    for (const item of seen) for (const next of graph.get(item) ?? []) seen.add(next);
    return seen;
  };
  return new Set([...edges].filter(([, [from, to]]) => reach(to).has(from)).map(([key]) => key));
}

function scanStack(ts, root, stack, rules, report) {
  const label = `apps/${stack}/src`;
  const src = join(root, label);
  const generated = join(src, "generated") + sep;
  const name = (path) => relative(root, path).split(sep).join("/");
  const files = listFiles(src).filter((path) => !(rules.generated && path.startsWith(generated)));
  const code = files.filter((path) => /\.tsx?$/.test(path));
  for (const path of files) {
    if (!code.includes(path) && !(rules.styles && path.endsWith(".css"))) report(name(path), `extensão não analisada (${GUIDE})`);
  }
  const edges = new Map();
  if (!code.length) {
    report(label, `nenhum arquivo analisado (${GUIDE})`);
    return { modules: 0, edges };
  }
  const options = compilerOptions(ts, join(root, `apps/${stack}/tsconfig.json`), `apps/${stack}/tsconfig.json`);
  const find = resolver(ts, options);
  const aliases = Object.keys(options.paths ?? {}).map((pattern) => pattern.split("*")[0]);

  for (const file of code) {
    const source = readSource(ts, file, name(file));
    const at = (node) => `${name(file)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
    for (const { node, specifier } of readReferences(ts, source)) {
      if (specifier === null) {
        report(at(node), `import dinâmico sem alvo literal (${GUIDE})`);
        continue;
      }
      const internal = /^[./]/.test(specifier) || aliases.some((prefix) => specifier.startsWith(prefix));
      const found = find(specifier, file);
      if (!internal && rules.packages.includes(specifier.replace(/^node:/, "").split("/")[0])) {
        report(at(node), rules.packageRule);
      } else if (!internal && (specifier.startsWith("@cbs/") || (found && !found.external && !found.path.startsWith(src + sep)))) {
        report(at(node), `import de fora de ${label} (AGENTS.md)`);
      } else if (internal || (found && !found.external)) {
        const path = found?.path ?? resolve(dirname(file), specifier);
        if (rules.generated && path.startsWith(generated)) continue;
        if (!found) report(at(node), `import interno que não resolve (${GUIDE})`);
        else if (!path.startsWith(src + sep)) report(at(node), `import de fora de ${label} (AGENTS.md)`);
        else if (!path.endsWith(".css")) edges.set(`${name(file)} -> ${name(path)}`, [name(file), name(path)]);
      }
    }
    for (const { node, rule } of readNetwork(ts, source, stack)) report(at(node), rule);
  }
  return { modules: code.length, edges };
}

function readSource(ts, file, label) {
  let source;
  try {
    source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  } catch {
    throw new Blocked(`${label} ilegível`);
  }
  if (source.parseDiagnostics.length) throw new Blocked(`${label} com erro de sintaxe`);
  return source;
}

async function scan(givenRoot, debt) {
  const ts = await loadTypeScript();
  const root = realpathSync(givenRoot);
  const messages = new Set();
  const report = (place, rule) => messages.add(`Fronteira: ${place}: ${rule}`);
  const summary = [];
  const cycles = new Set();
  for (const [stack, rules] of Object.entries(STACKS)) {
    const { modules, edges } = scanStack(ts, root, stack, rules, report);
    for (const edge of cyclic(edges)) cycles.add(edge);
    const owed = [...debt].filter((edge) => edge.startsWith(`apps/${stack}/`)).length;
    summary.push(`${stack}: ${modules} módulos, ${edges.size} arestas, ${owed} em dívida.`);
  }
  for (const edge of [...cycles].sort()) if (!debt.has(edge)) messages.add(`Ciclo novo: ${edge}`);
  for (const edge of [...debt].sort()) if (!cycles.has(edge)) messages.add(`Dívida resolvida: retire ${edge}`);
  return { messages: [...messages], summary };
}

export async function check(root, debt = DEBT) {
  return (await scan(root, debt)).messages;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { messages, summary } = await scan(fileURLToPath(new URL("../", import.meta.url)), DEBT);
    if (messages.length) {
      console.error(messages.join("\n"));
      process.exitCode = 1;
    } else console.log(summary.join("\n"));
  } catch (error) {
    console.error(`Bloqueio técnico: ${error instanceof Blocked ? error.message : "falha interna do verificador"}`);
    process.exitCode = 2;
  }
}
