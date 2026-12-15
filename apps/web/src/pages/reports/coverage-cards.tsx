import type { ReactNode } from "react";
import { CircleCheck, CircleHelp, type LucideIcon, Lock, LockOpen, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/card";
import { type Coverage, type CoverageSituacao, formatInstant, reasonLabel, SITUACAO_LABEL, SITUACAO_TONE } from "@/lib/coverage";

const ICON: Record<CoverageSituacao, LucideIcon> = { COMPLETA: CircleCheck, PARCIAL: TriangleAlert, INDETERMINADA: CircleHelp };

function Situation({ value }: { value: CoverageSituacao }) {
  const Icon = ICON[value];
  return <Badge tone={SITUACAO_TONE[value]}><Icon size={13} aria-hidden />{SITUACAO_LABEL[value]}</Badge>;
}

function Reasons({ codes }: { codes: string[] }) {
  if (codes.length === 0) return <p className="m-0 text-[13px] text-muted-foreground">Sem motivos registrados.</p>;
  return <ul className="m-0 grid list-none gap-1.5 p-0">{codes.map((code) => <li key={code} className="text-[13px]">
    {reasonLabel(code)}{reasonLabel(code) !== code && <> <code className="font-mono text-[11px] text-muted-foreground">{code}</code></>}
  </li>)}</ul>;
}

function Side({ title, situacao, motivos, children }: { title: string; situacao: CoverageSituacao; motivos: string[]; children?: ReactNode }) {
  return <section aria-label={`Cobertura ${title}`} className="grid content-start gap-2.5 px-4 py-3 sm:px-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="m-0 text-sm font-semibold">{title}</h3><Situation value={situacao} />
    </div>
    <Reasons codes={motivos} />
    {children}
  </section>;
}

export function CoverageCards({ data }: { data: Coverage }) {
  const { rfb, sap, combinado, bloqueio } = data;
  const ev = rfb.evidencia;
  return <div className="grid gap-0">
    <div className="grid divide-y divide-regua border-b border-regua md:grid-cols-3 md:divide-x md:divide-y-0">
      <Side title={data.escopo.environment === "demo" ? "Receita (simulador)" : "Receita Federal"} situacao={rfb.situacao} motivos={rfb.motivos}>
        <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-1 text-[13px]">
          <dt className="text-muted-foreground">Lotes</dt><dd className="m-0 text-right tabular">{rfb.abrangencia.lotes}</dd>
          <dt className="text-muted-foreground">Fatos visíveis</dt><dd className="m-0 text-right tabular">{rfb.abrangencia.fatosVisiveis}</dd>
          <dt className="text-muted-foreground">Conflitos</dt><dd className="m-0 text-right tabular">{rfb.abrangencia.conflitos}</dd>
          <dt className="text-muted-foreground">Lacunas</dt><dd className="m-0 text-right tabular">{rfb.abrangencia.lacunas}</dd>
        </dl>
      </Side>
      <Side title="SAP" situacao={sap.situacao} motivos={sap.motivos} />
      <Side title="Combinado" situacao={combinado.situacao} motivos={combinado.motivos} />
    </div>
    <div className="flex flex-wrap items-start gap-2 border-b border-regua px-4 py-3 text-sm sm:px-5">
      {bloqueio.fechamentoCompleto ? <Lock size={16} aria-hidden className="mt-0.5 text-warning" /> : <LockOpen size={16} aria-hidden className="mt-0.5 text-success" />}
      <p className="m-0"><span className="font-semibold">{bloqueio.fechamentoCompleto ? "Fechamento como completo: bloqueado." : "Fechamento como completo: liberado."}</span>{" "}
        {bloqueio.fechamentoCompleto && <>{reasonLabel(bloqueio.motivo)} <code className="font-mono text-[11px] text-muted-foreground">{bloqueio.motivo}</code></>}</p>
    </div>
    <details className="group px-4 py-3 sm:px-5">
      <summary className="cursor-pointer text-sm font-medium text-brand">Evidência da Receita</summary>
      <dl className="m-0 mt-3 grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-[11rem_1fr]">
        <dt className="text-muted-foreground">Corte da leitura</dt><dd className="m-0 tabular">{formatInstant(data.corte)}</dd>
        <dt className="text-muted-foreground">Hash SHA-256</dt><dd className="m-0 font-mono break-all">{ev.hash}</dd>
        <dt className="text-muted-foreground">Sequência da declaração</dt><dd className="m-0 tabular">{ev.declaracaoSeq ?? "Sem declaração"}</dd>
        <dt className="text-muted-foreground">Lotes</dt>
        <dd className="m-0">{ev.lotes.length ? <ul className="m-0 grid list-none gap-0.5 p-0">{ev.lotes.map((id) => <li key={id} className="font-mono break-all">{id}</li>)}</ul> : "Nenhum"}</dd>
        <dt className="text-muted-foreground">Conflitos</dt><dd className="m-0 font-mono break-all">{ev.conflitos.length ? ev.conflitos.join(", ") : <span className="font-sans">Nenhum</span>}</dd>
        <dt className="text-muted-foreground">Lacunas</dt>
        <dd className="m-0">{ev.lacunas.length ? <ul className="m-0 grid list-none gap-0.5 p-0">{ev.lacunas.map((gap, index) =>
          <li key={`${gap.em}-${index}`}>{gap.situacao}{gap.codigo ? ` · ${gap.codigo}` : ""} · <span className="tabular">{formatInstant(gap.em)}</span></li>)}</ul> : "Nenhuma"}</dd>
        <dt className="text-muted-foreground">Truncada</dt><dd className="m-0">{ev.truncada ? "Sim, acima do limite de leitura" : "Não"}</dd>
        <dt className="text-muted-foreground">Protocolo</dt><dd className="m-0 font-mono break-all">{data.correlationId}</dd>
      </dl>
    </details>
  </div>;
}
