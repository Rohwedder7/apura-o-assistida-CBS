import { Bar, BarChart, LabelList, type LabelProps, Line, LineChart, XAxis, YAxis } from "recharts";
import { ChartContainer } from "@/components/ui/chart";

/** Um ponto do gráfico: rótulo, geometria 0..10000 (calculada em bigint; null = lacuna) e o texto exato do valor. */
export type Ponto = { rotulo: string; tamanho: number | null; texto: string };
const chartConfig = { tamanho: { label: "Valor" } };
const num = (value: unknown) => (typeof value === "number" ? value : 0);

function ValorAoLado({ x, y, width, height, value }: LabelProps) {
  return <text x={num(x) + num(width) + 6} y={num(y) + num(height) / 2} dominantBaseline="central" fontSize={12} fill="var(--tinta)"
    className="tabular forced-colors:fill-[CanvasText]">{value}</text>;
}

/**
 * SPEC 05M: gráfico de UMA série em `--chart-1` (barras horizontais ou linha por PA). Só visual: o resumo vai em
 * role="img" e os valores exatos ficam em texto e na tabela alternativa. Sem animação, sem tooltip, sem barra empilhada,
 * eixo de valor oculto (a escala é a geometria inteira, nunca o dinheiro em ponto flutuante).
 */
export default function SerieChart({ tipo, pontos, resumo }: { tipo: "barras" | "linha"; pontos: Ponto[]; resumo: string }) {
  if (tipo === "barras") {
    return <ChartContainer config={chartConfig} role="img" aria-label={resumo} className="w-full !aspect-auto" style={{ height: `${pontos.length * 36 + 12}px` }}>
      <BarChart data={pontos} layout="vertical" margin={{ top: 4, right: 120, bottom: 4, left: 4 }} barCategoryGap="28%" accessibilityLayer={false}>
        <XAxis type="number" hide domain={[0, 10000]} />
        <YAxis type="category" dataKey="rotulo" width={148} tickLine={false} axisLine={{ stroke: "var(--regua)" }} fontSize={12} interval={0} />
        <Bar dataKey="tamanho" fill="var(--chart-1)" radius={[0, 4, 4, 0]} isAnimationActive={false}>
          <LabelList dataKey="texto" content={ValorAoLado} />
        </Bar>
      </BarChart>
    </ChartContainer>;
  }
  return <ChartContainer config={chartConfig} role="img" aria-label={resumo} className="h-[180px] w-full !aspect-auto">
    <LineChart data={pontos} margin={{ top: 12, right: 16, bottom: 0, left: 16 }} accessibilityLayer={false}>
      <XAxis dataKey="rotulo" tickLine={false} axisLine={{ stroke: "var(--regua)" }} fontSize={12} interval="preserveStartEnd" />
      <YAxis hide domain={[0, 10000]} />
      <Line dataKey="tamanho" stroke="var(--chart-1)" strokeWidth={2} dot={{ r: 3, fill: "var(--chart-1)" }} connectNulls={false}
        isAnimationActive={false} />
    </LineChart>
  </ChartContainer>;
}
