import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { navigate } from "@/lib/router";
import { cn } from "@/lib/utils";

/**
 * SPEC 05M: drill para /relatorios. O destino vem pronto de `lib/dashboards.ts` (funções de estado de /relatorios);
 * aqui só a navegação, que cria uma entrada de histórico (Voltar restaura a aba e os filtros do dashboard).
 */
export function DrillButton({ href, children = "Ver documentos", contexto, variant = "outline", className }: {
  href: string; children?: ReactNode; contexto: string; variant?: "outline" | "ghost"; className?: string;
}) {
  return <Button variant={variant} size="sm" className={className} onClick={() => navigate(href)}>
    {children}<span className="sr-only"> de {contexto} em Relatórios</span>
  </Button>;
}

/** Valor exato como botão de drill; ausente ou lacuna fica em texto (sem drill, nunca "0,00"). */
export function ValorDrill({ texto, href, contexto, className }: { texto: string; href?: string; contexto: string; className?: string }) {
  if (!href) return <span className={cn("whitespace-nowrap text-muted-foreground", className)}>{texto}</span>;
  return <Button variant="ghost" size="sm" className={cn("-mx-1.5 h-7 px-1.5 tabular font-normal text-foreground underline decoration-regua-forte underline-offset-4 hover:decoration-brand", className)}
    onClick={() => navigate(href)}>
    {texto}<ExternalLink size={12} aria-hidden className="text-muted-foreground" /><span className="sr-only"> · ver documentos de {contexto}</span>
  </Button>;
}
