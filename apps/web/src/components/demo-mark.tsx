import { FlaskConical } from "lucide-react";
import { Badge } from "@/components/ui/card";

/** Selo sólido de Demonstração (05G): ícone + palavra, borda sólida --tinta-2; tudo que ele marca vem do fixture sintético. */
export function DemoBadge({ label = "Demonstração", className }: { label?: string; className?: string }) {
  return <Badge tone="demo" data-demo="true" className={className}><FlaskConical size={12} aria-hidden />{label}</Badge>;
}
