import type { ReactNode } from "react";
import { ChevronRight, CircleCheck, Clock, type LucideIcon, ShieldQuestion } from "lucide-react";
import { useStickyHeight } from "@/components/shell/context-bar";
import { Badge, type BadgeTone } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { formatInstant } from "@/lib/coverage";
import { formatPa } from "@/lib/demo";
import {
  AMBIENTE_REL_LABEL, APROVACAO_LABEL, COBERTURA_LABEL, coberturaReceitaAviso, coberturaResumo, type Contexto, procedenciaReceita, type RelState,
  shortSha,
} from "@/lib/relatorios";

const COB: Record<string, { tone: BadgeTone; icon: LucideIcon }> = {
  COMPLETA: { tone: "success", icon: CircleCheck }, INCOMPLETA: { tone: "warning", icon: Clock }, NAO_IMPORTADA: { tone: "neutral", icon: ShieldQuestion },
};

export function Cob({ label, situacao }: { label: string; situacao: string }) {
  const style = COB[situacao] ?? COB.NAO_IMPORTADA;
  const Icon = style.icon;
  return <Badge tone={style.tone}><Icon size={12} aria-hidden />{label} {(COBERTURA_LABEL[situacao] ?? "não reconhecida").toLowerCase()}</Badge>;
}

function Cell({ term, children }: { term: string; children: ReactNode }) {
  return <div className="flex min-w-0 items-center gap-x-1.5">
    <dt className="text-xs text-muted-foreground">{term}</dt><dd className="m-0 min-w-0 text-sm font-medium whitespace-nowrap">{children}</dd>
  </div>;
}

/**
 * Faixa de contexto compacta (RF-01, SPEC 05J): ambiente, matriz, PA, corte, cobertura resumida por fonte e aprovação
 * fiscal (do contrato, não fixa). Procedência, lote/sha e a cobertura real do banco ficam em "Detalhes da cobertura".
 * Fixa sob a topbar em ≥1024 px (altura em --contextbar-h). Em 390 px vira <details> com resumo de ambiente, PA e cobertura.
 */
export function ContextStrip({ state, contexto, onDetails }: { state: RelState; contexto?: Contexto; onDetails(): void }) {
  const ref = useStickyHeight();
  const resumo = contexto ? coberturaResumo(contexto) : undefined;
  const cobertura = resumo ? <span className="flex flex-wrap gap-1"><Cob label="Receita" situacao={resumo.receita} /><Cob label="SAP" situacao={resumo.sap} /></span> : "—";
  const cells = <>
    <Cell term="Ambiente">{AMBIENTE_REL_LABEL[state.ambiente]}</Cell>
    <Cell term="Matriz"><span className="font-mono">{state.raiz}</span></Cell>
    <Cell term="PA"><span className="tabular">{formatPa(state.pa)}</span></Cell>
    <Cell term="Corte">{contexto ? <span className="tabular">{formatInstant(contexto.corte)}</span> : "—"}</Cell>
    <Cell term="Cobertura">{cobertura}</Cell>
    <Cell term="Aprovação fiscal">{contexto ? APROVACAO_LABEL[contexto.aprovacaoFiscal] ?? "Não reconhecida" : "—"}</Cell>
  </>;
  const details = <Button variant="ghost" size="sm" className="text-brand" onClick={onDetails}>Detalhes da cobertura</Button>;
  return <section ref={ref} aria-label="Contexto do relatório" className="z-10 rounded-surface border border-regua bg-folha lg:sticky lg:top-14">
    <details className="group md:hidden">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-gutter py-2 text-sm [&::-webkit-details-marker]:hidden">
        <ChevronRight size={16} aria-hidden className="shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none" />
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">{AMBIENTE_REL_LABEL[state.ambiente]}</span>
          <span className="tabular">PA {formatPa(state.pa)}</span>
          {resumo ? <span className="flex flex-wrap gap-1"><Cob label="Receita" situacao={resumo.receita} /><Cob label="SAP" situacao={resumo.sap} /></span> : null}
        </span>
      </summary>
      <div className="grid gap-2 border-t border-regua px-gutter py-2">
        <dl className="m-0 grid gap-1.5">{cells}</dl>
        <div>{details}</div>
      </div>
    </details>
    <div className="hidden flex-wrap items-center gap-x-4 gap-y-1 px-gutter py-1.5 md:flex">
      <dl className="m-0 contents">{cells}</dl>
      <div className="ml-auto"><Button variant="ghost" size="sm" className="text-brand" aria-label="Detalhes da cobertura" onClick={onDetails}>Detalhes</Button></div>
    </div>
  </section>;
}

/** Conteúdo do drawer "Detalhes da cobertura": procedência, lote por feed, cobertura por natureza e o aviso honesto. */
export function CoverageDetails({ contexto }: { contexto: Contexto }) {
  const proc = procedenciaReceita(contexto);
  const aviso = coberturaReceitaAviso(contexto);
  const cob = contexto.cobertura;
  return <div className="grid gap-4 px-gutter py-3 text-sm">
    {aviso && <p role="note" className="m-0 max-w-[70ch] text-[13px] text-tinta-2">{aviso}</p>}
    <dl className="m-0 grid gap-x-6 gap-y-2 sm:grid-cols-[11rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">Procedência da Receita</dt><dd className="m-0"><Badge tone="neutral"><CircleCheck size={12} aria-hidden />{proc.rotulo}</Badge></dd>
      {proc.feeds.map(({ feed, lote }) => <div key={feed} className="contents">
        <dt className="text-muted-foreground">{feed === "DEBITOS" ? "Lote de débitos" : "Lote de créditos"}</dt>
        <dd className="m-0">{lote ? <><code className="font-mono text-[13px]" title={lote.sha256}>{shortSha(lote.sha256)}</code>{" "}
          <span className="text-xs text-muted-foreground">versão <span className="tabular">{lote.versao}</span> · gravado em <span className="tabular">{formatInstant(lote.capturedAt)}</span></span></> : <span className="text-muted-foreground">Sem lote</span>}</dd>
      </div>)}
      <dt className="text-muted-foreground">Procedência do SAP</dt><dd className="m-0">{contexto.procedencia.sap.rotulo}</dd>
      <dt className="text-muted-foreground">Cobertura Receita</dt>
      <dd className="m-0 flex flex-wrap gap-1"><Cob label="Entradas" situacao={cob.receita.entrada.situacao} /><Cob label="Saídas" situacao={cob.receita.saida.situacao} /></dd>
      <dt className="text-muted-foreground">Cobertura SAP</dt>
      <dd className="m-0 flex flex-wrap gap-1"><Cob label="Entradas" situacao={cob.sap.entrada.situacao} /><Cob label="Saídas" situacao={cob.sap.saida.situacao} /></dd>
      <dt className="text-muted-foreground">Origem da cobertura</dt>
      <dd className="m-0">{contexto.environment === "demo" ? "Receita persistida no banco (simulador) · SAP declarado pelo cenário sintético" : "Receita persistida no banco · SAP não disponível neste ambiente"}</dd>
      <dt className="text-muted-foreground">Cálculo</dt><dd className="m-0">Calculado pela aplicação, somando os documentos do recorte</dd>
      <dt className="text-muted-foreground">Aprovação fiscal</dt><dd className="m-0">{APROVACAO_LABEL[contexto.aprovacaoFiscal] ?? "Não reconhecida"}</dd>
    </dl>
  </div>;
}
