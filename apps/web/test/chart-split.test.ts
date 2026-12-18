import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

// F1 · o Recharts sai do chunk da página de conciliações e só carrega com o gráfico (React.lazy), com altura reservada.
const SRC = new URL("../src/", import.meta.url).pathname;
const RECON = join(SRC, "pages/reconciliations");
const read = (path: string) => readFileSync(path, "utf8");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

test("o painel não importa os gráficos estaticamente; a rosca entra pelo resumo", () => {
  for (const name of ["index.tsx", "summary.tsx"]) {
    const page = read(join(RECON, name));
    assert.doesNotMatch(page, /import\s+[^;]*from\s+["']\.\/(status-chart|bridge-chart)["']/, name);
  }
  const summary = read(join(RECON, "summary.tsx"));
  assert.match(summary, /from\s+["']\.\/status-chart-lazy["']/);
  assert.match(summary, /<StatusChartLazy\s/);
  assert.doesNotMatch(summary, /<StatusChart\s/);
});

test("rosca e ponte carregam por React.lazy com altura reservada e falha contida", () => {
  const lazyFile = read(join(RECON, "status-chart-lazy.tsx"));
  assert.match(lazyFile, /lazy\(\(\) => import\(["']\.\/status-chart["']\)\)/);
  assert.match(lazyFile, /lazy\(\(\) => import\(["']\.\/bridge-chart["']\)\)/);
  assert.match(lazyFile, /<Suspense\s/);
  assert.match(lazyFile, /getDerivedStateFromError/);
  // Fallback de carga e mensagem de indisponível ocupam os mesmos 146 px da rosca (sem salto de layout).
  assert.ok((lazyFile.match(/h-\[146px\]/g) ?? []).length >= 2);
  assert.match(lazyFile, /<LoadingState label="Carregando gráfico"/);
  assert.match(lazyFile, /Gráfico indisponível\. A legenda traz as mesmas contagens\./);
  assert.match(read(join(RECON, "status-chart.tsx")), /h-\[146px\]/);
});

test("recharts só é importado pelos gráficos e pelo wrapper shadcn", () => {
  const users = sources(SRC).filter((path) => /from\s+["']recharts["']/.test(read(path))).map((path) => relative(SRC, path)).sort();
  // SPEC 05M: o gráfico de uma série dos dashboards (carregado por React.lazy em chart-lazy.tsx).
  assert.deepEqual(users, ["components/ui/chart.tsx", "pages/dashboards/serie-chart.tsx", "pages/reconciliations/bridge-chart.tsx",
    "pages/reconciliations/status-chart.tsx"]);
});

test("os arquivos novos não convertem valores para número de ponto flutuante", () => {
  for (const path of [join(RECON, "status-chart-lazy.tsx"), join(RECON, "bridge-chart.tsx"), join(RECON, "status-chart.tsx")]) {
    const text = read(path);
    for (const forbidden of ["Number(", "parseFloat", "toFixed"]) assert.ok(!text.includes(forbidden), `${path}: ${forbidden}`);
  }
});

test("o wrapper shadcn do gráfico mantém só o contêiner usado (sem tooltip/legenda mortos)", () => {
  const chart = read(join(SRC, "components/ui/chart.tsx"));
  assert.doesNotMatch(chart, /ChartTooltip|ChartLegend|useChart|getPayloadConfigFromPayload/);
  assert.match(chart, /function ChartContainer/);
});
