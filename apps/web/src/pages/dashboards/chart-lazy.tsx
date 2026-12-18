import { Component, lazy, type ReactNode, Suspense } from "react";
import { ChevronRight } from "lucide-react";
import { LoadingState } from "@/components/states";
import type { Ponto } from "./serie-chart";

// O Recharts fica num chunk próprio, baixado só com o gráfico (como a rosca e a ponte da 05G).
const SerieChart = lazy(() => import("./serie-chart"));

class ChartBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/** Gráfico de uma série com a mesma altura na carga, no gráfico e na falha; os valores exatos estão na tabela ao lado. */
export function SerieChartLazy({ tipo, pontos, resumo }: { tipo: "barras" | "linha"; pontos: Ponto[]; resumo: string }) {
  const altura = tipo === "barras" ? `${pontos.length * 36 + 12}px` : "180px";
  return <div style={{ minHeight: altura }}>
    <ChartBoundary fallback={<p role="status" className="m-0 flex items-center text-sm text-muted-foreground" style={{ height: altura }}>
        Gráfico indisponível. A tabela traz os mesmos valores.
      </p>}>
      <Suspense fallback={<div style={{ height: altura }}><LoadingState label="Carregando gráfico" lines={3} /></div>}>
        <SerieChart tipo={tipo} pontos={pontos} resumo={resumo} />
      </Suspense>
    </ChartBoundary>
  </div>;
}

/** Tabela alternativa do gráfico (`<details>`): rótulo e valor exato de cada ponto, inclusive as lacunas. */
export function SerieTabela({ titulo, colunas, linhas }: { titulo: string; colunas: [string, string]; linhas: { rotulo: string; texto: string }[] }) {
  return <details className="group mt-2">
    <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 text-[13px] font-medium text-brand pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
      <ChevronRight size={14} aria-hidden className="shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none" />Ver tabela<span className="sr-only"> de {titulo}</span>
    </summary>
    <table className="mt-1 w-full border-separate border-spacing-0 text-[13px]">
      <caption className="sr-only">{titulo}</caption>
      <thead><tr>
        <th scope="col" className="border-b border-regua bg-folha-2 px-2 py-1.5 text-left font-medium text-muted-foreground">{colunas[0]}</th>
        <th scope="col" className="border-b border-regua bg-folha-2 px-2 py-1.5 text-right font-medium text-muted-foreground">{colunas[1]}</th>
      </tr></thead>
      <tbody>{linhas.map((linha) => <tr key={linha.rotulo}>
        <th scope="row" className="border-b border-regua px-2 py-1.5 text-left font-normal">{linha.rotulo}</th>
        <td className="border-b border-regua px-2 py-1.5 text-right tabular">{linha.texto}</td>
      </tr>)}</tbody>
    </table>
  </details>;
}
