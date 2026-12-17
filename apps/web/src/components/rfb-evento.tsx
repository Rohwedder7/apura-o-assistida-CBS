import { CircleAlert, CircleCheck, Clock } from "lucide-react";
import { httpText, type Motivo, motivoLabel } from "@/lib/receita-auditoria";
import { type Resultado, RESULTADO_LABEL } from "@/lib/receita-monitoramento";

/**
 * SPEC 06G · peças de um evento da Receita, usadas na linha do tempo do monitoramento e na trilha de auditoria da
 * consulta. Resultado sempre por ícone + palavra (nunca só cor); HTTP como texto ("HTTP 500" ou "HTTP não registrado")
 * e motivo em pt-BR.
 */
export const RESULTADO_ICON: Record<Resultado, { icon: typeof CircleCheck; className: string }> = {
  SUCESSO: { icon: CircleCheck, className: "text-success" },
  FALHA: { icon: CircleAlert, className: "text-destructive" },
  PENDENTE: { icon: Clock, className: "text-muted-foreground" },
};

export function ResultadoEvento({ resultado }: { resultado: Resultado }) {
  const { icon: Icon, className } = RESULTADO_ICON[resultado];
  return <span className={`inline-flex items-center gap-1 font-medium ${className}`}><Icon size={14} aria-hidden />{RESULTADO_LABEL[resultado]}</span>;
}

export function HttpEvento({ httpStatus, motivo }: { httpStatus: number | null; motivo: Motivo | null }) {
  const reason = motivoLabel(motivo);
  return <span>
    <span className="tabular">{httpText(httpStatus)}</span>
    {reason && <span> · {reason}</span>}
  </span>;
}
