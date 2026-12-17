import { CircleHelp } from "lucide-react";
import { StatusBadge, StatusRule, STATUS_STYLE } from "@/components/status-badge";
import { Badge } from "@/components/ui/card";
import { situacaoLabel } from "@/lib/relatorios";
import type { Situacao } from "@/lib/url-state";

const isSituacao = (status: string): status is Situacao => Object.hasOwn(STATUS_STYLE, status);

/** Situação por ícone + palavra (nunca só cor). */
export function SituacaoBadge({ status }: { status: string }) {
  if (isSituacao(status)) return <StatusBadge status={status} />;
  return <Badge tone="neutral"><CircleHelp size={13} aria-hidden strokeWidth={2.2} />{situacaoLabel(status)}</Badge>;
}

/** Filete de situação de 4 px à esquerda da linha ou do cartão. */
export function SituacaoRule({ status }: { status: string }) {
  return isSituacao(status) ? <StatusRule status={status} /> : <span aria-hidden className="absolute inset-y-0 left-0 w-1 bg-signal-neutral" />;
}
