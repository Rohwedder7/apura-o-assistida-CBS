import type { ReactNode } from "react";
import { CircleCheck, Clock, type LucideIcon, ShieldQuestion } from "lucide-react";
import { useStickyHeight } from "@/components/shell/context-bar";
import { Badge, type BadgeTone } from "@/components/ui/card";
import { formatInstant } from "@/lib/coverage";
import { formatPa } from "@/lib/demo";
import { AMBIENTE_REL_LABEL, COBERTURA_LABEL, coberturaReceitaAviso, type Contexto, procedenciaReceita, type RelState, shortSha } from "@/lib/relatorios";

const COB: Record<string, { tone: BadgeTone; icon: LucideIcon }> = {
  COMPLETA: { tone: "success", icon: CircleCheck }, INCOMPLETA: { tone: "warning", icon: Clock }, NAO_IMPORTADA: { tone: "neutral", icon: ShieldQuestion },
};

function Cob({ label, situacao }: { label: string; situacao: string }) {
  const style = COB[situacao] ?? COB.NAO_IMPORTADA;
  const Icon = style.icon;
  return <Badge tone={style.tone}><Icon size={12} aria-hidden />{label}: {COBERTURA_LABEL[situacao] ?? "Não reconhecida"}</Badge>;
}

function Cell({ term, children }: { term: string; children: ReactNode }) {
  return <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
    <dt className="text-xs text-muted-foreground">{term}</dt><dd className="m-0 min-w-0 text-sm font-medium">{children}</dd>
  </div>;
}

/** Procedência persistida da Receita (lote por feed, sha curto com o completo no title) e aviso de cobertura (SPEC 05I). */
function Procedencia({ contexto }: { contexto: Contexto }) {
  const proc = procedenciaReceita(contexto);
  const aviso = coberturaReceitaAviso(contexto);
  return <div className="mt-2 grid gap-1.5 border-t border-regua pt-2">
    <dl className="m-0 flex flex-wrap items-center gap-x-5 gap-y-1.5">
      <Cell term="Procedência"><Badge tone="neutral"><CircleCheck size={12} aria-hidden />{proc.rotulo}</Badge></Cell>
      {proc.feeds.map(({ feed, lote }) => <Cell key={feed} term={feed === "DEBITOS" ? "Lote de débitos" : "Lote de créditos"}>
        {lote ? <span className="flex flex-wrap items-baseline gap-x-1.5"><code className="font-mono text-[13px]" title={lote.sha256}>{shortSha(lote.sha256)}</code>
          <span className="text-xs text-muted-foreground">versão <span className="tabular">{lote.versao}</span> · <span className="tabular">{formatInstant(lote.capturedAt)}</span></span></span>
          : <span className="text-muted-foreground">Sem lote</span>}
      </Cell>)}
      <Cell term="SAP">{contexto.procedencia.sap.rotulo}</Cell>
    </dl>
    {aviso && <p role="note" className="m-0 text-[13px] text-tinta-2">{aviso}</p>}
  </div>;
}

/**
 * Contexto fiscal da visão (RF-01): ambiente, matriz, PA, corte, cobertura declarada de cada fonte por natureza e a
 * aprovação fiscal. Fixa sob a topbar em ≥1024 px; a altura alimenta --contextbar-h (scroll-padding).
 */
export function ContextStrip({ state, contexto, recorte }: { state: RelState; contexto?: Contexto; recorte?: string }) {
  const ref = useStickyHeight();
  const cob = contexto?.cobertura;
  return <section ref={ref} aria-label="Contexto do relatório"
    className="z-10 rounded-surface border border-regua bg-folha px-gutter py-2.5 lg:sticky lg:top-14">
    <dl className="m-0 flex flex-wrap items-center gap-x-5 gap-y-2">
      <Cell term="Ambiente">{AMBIENTE_REL_LABEL[state.ambiente]}</Cell>
      <Cell term="Matriz"><span className="font-mono">{state.raiz}</span></Cell>
      <Cell term="PA"><span className="tabular">{formatPa(state.pa)}</span></Cell>
      <Cell term="Corte">{contexto ? <span className="tabular">{formatInstant(contexto.corte)}</span> : "—"}</Cell>
      <Cell term="Recorte">{recorte === "RECORTE_FILTRADO" ? "Filtrado" : recorte ? "Período completo" : "—"}</Cell>
      <Cell term="Aprovação fiscal">Não aprovada</Cell>
    </dl>
    {cob && <dl className="m-0 mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-regua pt-2">
      <Cell term="Cobertura Receita"><span className="flex flex-wrap gap-1"><Cob label="Entradas" situacao={cob.receita.entrada.situacao} /><Cob label="Saídas" situacao={cob.receita.saida.situacao} /></span></Cell>
      <Cell term="Cobertura SAP"><span className="flex flex-wrap gap-1"><Cob label="Entradas" situacao={cob.sap.entrada.situacao} /><Cob label="Saídas" situacao={cob.sap.saida.situacao} /></span></Cell>
      <Cell term="Origem da cobertura">{state.ambiente === "demo"
        ? "Receita persistida no banco (simulador) · SAP declarado pelo cenário sintético"
        : "Receita persistida no banco · SAP não disponível neste ambiente"}</Cell>
    </dl>}
    {contexto && <Procedencia contexto={contexto} />}
  </section>;
}
