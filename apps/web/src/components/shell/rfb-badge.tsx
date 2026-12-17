import { useEffect, useState } from "react";
import { CircleHelp, FlaskConical, ShieldAlert } from "lucide-react";
import { Badge } from "@/components/ui/card";
import type { Role } from "@/lib/permissions";
import { fetchStatus, RFB_CONFIG_CHANGED, rfbSeal, sealGroupLabel, showsSeal } from "@/lib/receita";
import { useResource } from "@/lib/use-resource";

const ICON = { qas: FlaskConical, prd: ShieldAlert, indisponivel: CircleHelp } as const;

/**
 * SPEC 06F-2 · selo do ambiente ativo da Receita na topbar, só para ADMIN e só nas telas que usam a integração. Relê o
 * /status ao abrir cada tela e quando esta aba salva, recarrega ou recebe 409 da configuração (evento local); sem polling. Em telas estreitas mostra
 * só a sigla e o texto completo fica para o leitor de tela.
 */
export function RfbBadge({ path, role }: { path: string; role: Role }) {
  const enabled = showsSeal(path, role);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => setTick((value) => value + 1);
    window.addEventListener(RFB_CONFIG_CHANGED, refresh);
    return () => window.removeEventListener(RFB_CONFIG_CHANGED, refresh);
  }, [enabled]);
  // Relê ao trocar de tela (path) e a cada aviso local (salvar, recarregar ou 409 de configuração nesta aba).
  const status = useResource((signal) => fetchStatus(signal), [tick, path], enabled);
  const seal = enabled ? rfbSeal(status.data, Boolean(status.error)) : undefined;
  if (!seal) return null;
  const Icon = ICON[seal.icone];
  const label = sealGroupLabel(path);
  return <span role={label ? "group" : undefined} aria-label={label} className="inline-flex shrink-0">
    <Badge tone={seal.tom}>
      <Icon size={12} aria-hidden />
      <span aria-hidden className="sm:hidden">{seal.curto}</span>
      <span className="sr-only sm:not-sr-only">{seal.texto}</span>
    </Badge>
  </span>;
}
