import { cn } from "@/lib/utils";

/** Marca: folha com filetes de razão. Só SVG inline, sem asset externo. `markOnly` mostra só o símbolo (trilho recolhido). */
export function Brand({ className = "", compact = false, markOnly = false }: { className?: string; compact?: boolean; markOnly?: boolean }) {
  return <span className={cn("inline-flex items-center gap-2.5 text-[15px] font-semibold tracking-[-0.015em] text-tinta", className)}>
    <svg aria-hidden viewBox="0 0 24 24" className="size-6 shrink-0">
      <rect x="1" y="1" width="22" height="22" rx="2" fill="#151d26" />
      <path d="M6 8h12M6 12h12M6 16h7" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M16 16h2" stroke="#7fb3e0" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
    {!markOnly && <span className="leading-tight">Apuração Assistida{!compact && <span className="ml-1.5 font-normal text-muted-foreground">CBS</span>}</span>}
  </span>;
}
