import type { ReactNode } from "react";
import { Alert } from "@/components/ui/card";
import { formatInstant } from "@/lib/coverage";
import { type ContextoDash, contagemDecimal, escalaBarras, escalaLinha } from "@/lib/dashboards";
import { formatPa } from "@/lib/demo";
import { formatMoney } from "@/lib/money";
import { AMBIENTE_REL_LABEL } from "@/lib/relatorios";
import { cn } from "@/lib/utils";
import { SerieChartLazy, SerieTabela } from "./chart-lazy";
import { DrillButton, ValorDrill } from "./drill";

/** Faixa de contexto da resposta (RF-01): ambiente, matriz, PA, janela, corte e cobertura do PA, aprovação fiscal. */
export function ContextoDash({ contexto }: { contexto: ContextoDash }) {
  const cobertura = contexto.cobertura[contexto.pa];
  const corte = contexto.cortes[contexto.pa];
  return <dl aria-label="Contexto do dashboard" className="m-0 flex flex-wrap gap-x-5 gap-y-1 rounded-surface border border-regua bg-folha px-gutter py-2 text-[13px]">
    <div className="flex gap-1"><dt className="text-muted-foreground">Ambiente</dt><dd className="m-0">{AMBIENTE_REL_LABEL[contexto.environment]}</dd></div>
    <div className="flex gap-1"><dt className="text-muted-foreground">Matriz</dt><dd className="m-0 font-mono">{contexto.baseCnpj}</dd></div>
    <div className="flex gap-1"><dt className="text-muted-foreground">PA</dt><dd className="m-0 tabular">{formatPa(contexto.pa)}</dd></div>
    <div className="flex gap-1"><dt className="text-muted-foreground">Janela</dt><dd className="m-0 tabular">{formatPa(contexto.paDe)} a {formatPa(contexto.paAte)}</dd></div>
    <div className="flex gap-1"><dt className="text-muted-foreground">Conhecimento até</dt><dd className="m-0 tabular">{formatInstant(contexto.corteConhecimento)}</dd></div>
    {corte && corte !== contexto.corteConhecimento && <div className="flex gap-1"><dt className="text-muted-foreground">Corte do PA</dt><dd className="m-0 tabular">{formatInstant(corte)}</dd></div>}
    <div className="flex gap-1"><dt className="text-muted-foreground">Cobertura da Receita</dt><dd className="m-0">{cobertura === null || cobertura === undefined ? "Sem dados no PA" : cobertura === "COMPLETA" ? "Completa" : "Incompleta"}</dd></div>
    <div className="flex gap-1"><dt className="text-muted-foreground">Aprovação fiscal</dt><dd className="m-0">Não aprovada</dd></div>
  </dl>;
}

/** Avisos do PA escolhido: lacuna (sem lote) e cobertura não declarada completa. */
export function AvisosPa({ contexto }: { contexto: ContextoDash }) {
  const cobertura = contexto.cobertura[contexto.pa];
  if (cobertura === null || cobertura === undefined) {
    return <Alert tone="info">Sem dados no PA {formatPa(contexto.pa)}: não há lote da Receita neste escopo. É uma lacuna, não um valor zero; os outros meses da janela continuam visíveis.</Alert>;
  }
  if (cobertura !== "COMPLETA") {
    return <Alert tone="warning">Cobertura da Receita não declarada completa neste PA: os totais podem mudar com novos lotes. A cobertura é declarada por feed, não por competência.</Alert>;
  }
  return null;
}

/** Painel com título por filete (h3) usado dentro de uma aba; comparações ficam em painéis lado a lado. */
export function Painel({ id, titulo, grupo, children, acao, className }: {
  id: string; titulo: string; grupo?: string; children: ReactNode; acao?: ReactNode; className?: string;
}) {
  return <section aria-labelledby={id} className={cn("min-w-0 rounded-surface border border-regua bg-folha", className)}>
    <header className="flex flex-wrap items-start justify-between gap-2 border-b border-regua px-gutter py-2.5">
      <div className="min-w-0">
        <h3 id={id} className="m-0 text-sm font-semibold">{titulo}</h3>
        {grupo && <p className="m-0 text-xs text-muted-foreground">{grupo}</p>}
      </div>
      {acao}
    </header>
    <div className="p-gutter">{children}</div>
  </section>;
}

export type PontoPa = { pa: string; valor: string | null; semDados: boolean };
const textoPa = (ponto: PontoPa, formatar: (v: string) => string) => (ponto.semDados ? "Sem dados no PA" : ponto.valor === null ? "Não informado" : formatar(ponto.valor));

/** Linha de UMA série por PA, com o valor exato do PA escolhido, a tabela alternativa e o drill desse PA. */
export function LinhaPainel({ id, titulo, grupo, pontos, pa, href, formatar = formatMoney }: {
  id: string; titulo: string; grupo: string; pontos: PontoPa[]; pa: string; href?: string; formatar?: (v: string) => string;
}) {
  const tamanhos = escalaLinha(pontos.map((p) => (p.semDados ? null : p.valor)));
  const atual = pontos.find((p) => p.pa === pa);
  const comValor = tamanhos.filter((t) => t !== null).length;
  const resumo = `${titulo} por PA: ${pontos.map((p) => `${formatPa(p.pa)} ${textoPa(p, formatar)}`).join("; ")}`;
  return <Painel id={id} titulo={titulo} grupo={grupo}
    acao={href && atual && !atual.semDados && atual.valor !== null ? <DrillButton href={href} contexto={`${titulo} em ${formatPa(pa)}`} /> : undefined}>
    <p className="m-0 mb-2 text-[13px] text-muted-foreground">{formatPa(pa)}: <span className="font-semibold text-foreground tabular">{atual ? textoPa(atual, formatar) : "Sem dados no PA"}</span></p>
    {comValor < 2
      ? <p className="m-0 mb-2 text-[13px] text-muted-foreground">O gráfico aparece a partir de dois períodos com valor nesta janela.</p>
      : <SerieChartLazy tipo="linha" resumo={resumo} pontos={pontos.map((p, i) => ({ rotulo: formatPa(p.pa), tamanho: tamanhos[i], texto: textoPa(p, formatar) }))} />}
    <SerieTabela titulo={`${titulo} por PA`} colunas={["PA", "Valor"]} linhas={pontos.map((p) => ({ rotulo: formatPa(p.pa), texto: textoPa(p, formatar) }))} />
  </Painel>;
}

export type Barra = { id: string; rotulo: string; valor: string | null; href?: string; contagem?: boolean };
const textoBarra = (barra: Barra) => (barra.valor === null ? "Não informado" : barra.contagem ? `${barra.valor.replace(/\.00$/, "")} doc.` : formatMoney(barra.valor));

/** Barras horizontais de UMA série (estágios, situações, ranking) com a lista exata e o drill de cada barra. */
export function BarrasLista({ titulo, barras, colunaValor = "Valor", lista = true }: { titulo: string; barras: Barra[]; colunaValor?: string; lista?: boolean }) {
  const tamanhos = escalaBarras(barras.map((b) => b.valor));
  const resumo = `${titulo}: ${barras.map((b) => `${b.rotulo} ${textoBarra(b)}`).join("; ")}`;
  return <>
    <SerieChartLazy tipo="barras" resumo={resumo} pontos={barras.map((b, i) => ({ rotulo: b.rotulo, tamanho: tamanhos[i], texto: textoBarra(b) }))} />
    {lista && <ul aria-label={titulo} className="m-0 mt-2 grid list-none gap-0 p-0 text-[13px]">
      {barras.map((barra) => <li key={barra.id} className="flex min-h-9 flex-wrap items-center justify-between gap-x-3 border-b border-regua py-1 last:border-b-0">
        <span>{barra.rotulo}</span>
        <ValorDrill texto={textoBarra(barra)} href={barra.valor === null ? undefined : barra.href} contexto={barra.rotulo} />
      </li>)}
    </ul>}
    <SerieTabela titulo={titulo} colunas={["Item", colunaValor]} linhas={barras.map((b) => ({ rotulo: b.rotulo, texto: textoBarra(b) }))} />
  </>;
}

export const contagemBarra = (id: string, rotulo: string, n: number | null, href?: string): Barra =>
  ({ id, rotulo, valor: contagemDecimal(n), href: n ? href : undefined, contagem: true });

/** Tabela por PA (≥768 px, só a região rola, PA fixo à esquerda) e cartões com `<dl>` em 390 px. Cada valor tem drill. */
export function TabelaPorPa<T extends { pa: string; semDados: boolean }>({ titulo, id, linhas, colunas }: {
  titulo: string; id: string; linhas: T[];
  colunas: { id: string; rotulo: string; valor(linha: T): string | null; texto?(valor: string): string; href?(linha: T): string | undefined }[];
}) {
  const celula = (linha: T, coluna: (typeof colunas)[number]) => {
    if (linha.semDados) return <span className="text-muted-foreground">Sem dados no PA</span>;
    const valor = coluna.valor(linha);
    const texto = valor === null ? "Não informado" : (coluna.texto ?? formatMoney)(valor);
    return <ValorDrill texto={texto} href={valor === null ? undefined : coluna.href?.(linha)} contexto={`${coluna.rotulo} em ${formatPa(linha.pa)}`} />;
  };
  return <section aria-labelledby={id} className="min-w-0 rounded-surface border border-regua bg-folha">
    <h3 id={id} className="m-0 border-b border-regua px-gutter py-2.5 text-sm font-semibold">{titulo}</h3>
    <ul aria-label={titulo} className="m-0 grid list-none gap-px bg-regua p-0 md:hidden">
      {linhas.map((linha) => <li key={linha.pa} className="grid gap-1.5 bg-folha px-gutter py-3">
        <h4 className="m-0 text-sm font-semibold tabular">{formatPa(linha.pa)}</h4>
        <dl className="m-0 grid gap-1 text-[13px]">
          {colunas.map((coluna) => <div key={coluna.id} className="flex flex-wrap items-center justify-between gap-x-3">
            <dt className="text-muted-foreground">{coluna.rotulo}</dt><dd className="m-0 text-right">{celula(linha, coluna)}</dd>
          </div>)}
        </dl>
      </li>)}
    </ul>
    <div role="region" aria-labelledby={id} tabIndex={0} className="hidden max-h-[28rem] overflow-auto md:block">
      <table className="w-full border-separate border-spacing-0 text-[13px]">
        <caption className="sr-only">{titulo}; sem total entre PAs</caption>
        <thead className="sticky top-0 z-[2]"><tr>
          <th scope="col" className="sticky left-0 z-[3] border-r border-b border-regua bg-folha-2 py-2 pr-2 pl-gutter text-left font-medium text-muted-foreground">PA</th>
          {colunas.map((coluna) => <th key={coluna.id} scope="col" className="border-b border-regua bg-folha-2 px-2 py-2 text-right font-medium text-muted-foreground">{coluna.rotulo}</th>)}
        </tr></thead>
        <tbody>{linhas.map((linha) => <tr key={linha.pa} className="group">
          <th scope="row" className="sticky left-0 z-[1] border-r border-b border-regua bg-folha py-1.5 pr-2 pl-gutter text-left font-medium tabular group-hover:bg-mesa">{formatPa(linha.pa)}</th>
          {colunas.map((coluna) => <td key={coluna.id} className="border-b border-regua px-2 py-1.5 text-right tabular group-hover:bg-mesa">{celula(linha, coluna)}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}
