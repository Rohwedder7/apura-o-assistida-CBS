import { Bar, BarChart, Cell, LabelList, type LabelProps, XAxis, YAxis } from "recharts";
import { ChartContainer } from "@/components/ui/chart";
import type { BridgeBar } from "@/lib/demo";

const chartConfig = { size: { label: "Valor" } };
const num = (value: unknown) => (typeof value === "number" ? value : 0);

/** Rótulo em uma linha acima da barra (o padrão do Recharts quebra o texto na largura da barra e corta o topo). */
function ValueLabel({ x, y, width, value }: LabelProps) {
  return <text x={num(x) + num(width) / 2} y={num(y) - 8} textAnchor="middle" fontSize={12} fill="var(--tinta)" className="tabular forced-colors:fill-[CanvasText]">{value}</text>;
}

/**
 * Ponte em cascata (05G). A geometria vem de `bridgeBars` (inteiros 0..10000 calculados em bigint); os rótulos são os
 * textos exatos de `formatCents`. A base é transparente, o eixo Y fica oculto e não há animação.
 */
export default function BridgeChart({ bars, summary }: { bars: BridgeBar[]; summary: string }) {
  return <ChartContainer config={chartConfig} role="img" aria-label={summary} className="h-[220px] w-full !aspect-auto">
    {/* Sem camada de teclado do Recharts: o SVG focável não tinha foco visível; os valores estão na lista ao lado. */}
    <BarChart data={bars} margin={{ top: 28, right: 8, bottom: 0, left: 8 }} barCategoryGap="22%" accessibilityLayer={false}>
      <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "var(--regua)" }} interval={0} fontSize={12} />
      <YAxis hide domain={[0, 10000]} />
      <Bar dataKey="offset" stackId="ponte" fill="transparent" isAnimationActive={false} />
      <Bar dataKey="size" stackId="ponte" radius={[4, 4, 0, 0]} isAnimationActive={false}>
        {bars.map((bar) => <Cell key={bar.key} fill={bar.total ? "var(--primary)" : "var(--signal-neutral)"} />)}
        <LabelList dataKey="value" content={ValueLabel} />
      </Bar>
    </BarChart>
  </ChartContainer>;
}
