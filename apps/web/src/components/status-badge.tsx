import { CircleCheck, CircleMinus, Clock, type LucideIcon, TriangleAlert } from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/card";
import { STATUS_LABEL } from "@/lib/demo";
import type { Situacao } from "@/lib/url-state";
import { cn } from "@/lib/utils";

/** Situação por forma (glifo), palavra e filete; nunca só por cor. Sem círculo tracejado (05G): pendente usa relógio. */
export const STATUS_STYLE: Record<Situacao, { tone: BadgeTone; icon: LucideIcon; rule: string; fill: string; dot: string }> = {
  conciliado: { tone: "success", icon: CircleCheck, rule: "bg-signal-ok", fill: "var(--signal-ok)", dot: "bg-signal-ok forced-colors:bg-[CanvasText]" },
  divergente: { tone: "warning", icon: TriangleAlert, rule: "bg-signal-warn", fill: "var(--signal-warn)", dot: "bg-signal-warn forced-colors:bg-[CanvasText]" },
  so_receita: { tone: "danger", icon: CircleMinus, rule: "bg-signal-bad", fill: "var(--signal-bad)", dot: "bg-signal-bad forced-colors:bg-[CanvasText]" },
  // Anel sólido: distingue "Só SAP" de "Só Receita" pela forma, não só pela palavra.
  so_sap: { tone: "danger", icon: CircleMinus, rule: "bg-signal-bad", fill: "var(--signal-bad)", dot: "border-2 border-signal-bad bg-folha forced-colors:border-[CanvasText]" },
  cobertura_pendente: { tone: "neutral", icon: Clock, rule: "bg-signal-neutral", fill: "var(--signal-neutral)", dot: "bg-signal-neutral forced-colors:bg-[CanvasText]" },
};

export function StatusBadge({ status, className }: { status: Situacao; className?: string }) {
  const { tone, icon: Icon } = STATUS_STYLE[status];
  return <Badge tone={tone} className={className}><Icon size={13} aria-hidden strokeWidth={2.2} />{STATUS_LABEL[status]}</Badge>;
}

/** Filete de 4 px à esquerda da linha (tabelas fora do painel de análise). */
export function StatusRule({ status, className }: { status: Situacao; className?: string }) {
  return <span aria-hidden className={cn("absolute inset-y-0 left-0 w-1", STATUS_STYLE[status].rule, className)} />;
}

/** Painel de análise (05G): bolinha (cheia ou em anel) decorativa + palavra; a palavra é a informação. */
export function StatusDot({ status, className }: { status: Situacao; className?: string }) {
  return <span className={cn("inline-flex items-center gap-2 whitespace-nowrap", className)}>
    <span aria-hidden className={cn("size-3 shrink-0 rounded-pill", STATUS_STYLE[status].dot)} />
    {STATUS_LABEL[status]}
  </span>;
}
