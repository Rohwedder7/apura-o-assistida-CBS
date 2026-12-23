import type { ReactNode } from "react";
import { Ban, ChevronRight, CircleAlert, Info, Lock, MapPinOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { type ApiError, repetirResolve } from "@/lib/api";
import { PENDING, type PendingId } from "@/lib/capabilities";
import { NO_COMPANY_TITLE } from "@/lib/permissions";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";

export function LoadingState({ label, lines = 3, className }: { label: string; lines?: number; className?: string }) {
  return <div role="status" aria-live="polite" className={cn("grid gap-2.5", className)}>
    <span className="sr-only">{label}</span>
    {Array.from({ length: lines }, (_, index) =>
      <span key={index} aria-hidden className="block h-4 animate-pulse rounded-hair bg-mesa forced-colors:bg-[GrayText]" style={{ width: `${92 - index * 14}%` }} />)}
  </div>;
}

/**
 * `embedded`: dentro de um painel, sem caixa própria (evita caixa dentro de caixa) e com o recuo do painel.
 * Sem `embedded`, é uma superfície solta com o mesmo raio e recuo dos painéis.
 */
function StateFrame({ icon, title, children, action, role, tone = "neutral", embedded = false, className }: {
  icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode; role?: "alert" | "status";
  tone?: "neutral" | "error"; embedded?: boolean; className?: string;
}) {
  return <div role={role} className={cn("flex gap-3 px-gutter",
    embedded ? "py-6" : "rounded-surface border py-4",
    !embedded && (tone === "error" ? "border-destructive/35 bg-destructive-soft" : "border-regua bg-folha"),
    embedded && tone === "error" && "bg-destructive-soft", className)}>
    <span aria-hidden className={cn("mt-0.5 shrink-0", tone === "error" ? "text-destructive" : "text-muted-foreground")}>{icon}</span>
    <div className="min-w-0">
      <p className={cn("m-0 font-semibold", tone === "error" && "text-destructive")}>{title}</p>
      {children && <div className="mt-1 max-w-[70ch] text-sm text-muted-foreground">{children}</div>}
      {action && <div className="mt-3 flex flex-wrap gap-2">{action}</div>}
    </div>
  </div>;
}

/** `live={false}` quando outra região viva (ex.: a contagem) já anuncia a mudança; evita anúncio duplicado. */
export function EmptyState({ title, children, action, embedded, live = true, className }: {
  title: string; children?: ReactNode; action?: ReactNode; embedded?: boolean; live?: boolean; className?: string;
}) {
  return <StateFrame icon={<Info size={18} />} title={title} action={action} role={live ? "status" : undefined}
    embedded={embedded} className={className}>{children}</StateFrame>;
}

export function ErrorState({ error, title = "Não foi possível carregar", onRetry, embedded, className }: {
  error: ApiError | string; title?: string; onRetry?: () => void; embedded?: boolean; className?: string;
}) {
  const message = typeof error === "string" ? error : error.message;
  const correlation = typeof error === "string" ? undefined : error.correlationId;
  return <StateFrame icon={<CircleAlert size={18} />} title={title} role="alert" tone="error" embedded={embedded} className={className}
    action={onRetry && repetirResolve(error) && <Button variant="outline" size="sm" onClick={onRetry}>Tentar novamente</Button>}>
    <span className="text-destructive">{message}</span>
    {correlation && <span className="mt-1 block text-[13px] text-tinta-2">Protocolo para suporte: <code className="font-mono">{correlation}</code></span>}
  </StateFrame>;
}

export function RestrictedState({ title = "Acesso restrito a administradores", children }: { title?: string; children?: ReactNode }) {
  return <StateFrame icon={<Lock size={18} />} title={title} role="status">
    {children ?? "Seu perfil não inclui esta área. Se precisar dela, peça a um administrador. O servidor também recusa a operação."}
  </StateFrame>;
}

/** Sem props: rota inexistente. Com props: recurso inexistente dentro de uma área (texto e saída próprios). */
export function NotFoundState({ title = "Página não encontrada", children, action, embedded, className }: {
  title?: string; children?: ReactNode; action?: ReactNode; embedded?: boolean; className?: string;
} = {}) {
  return <StateFrame icon={<MapPinOff size={18} />} title={title} role="status" embedded={embedded} className={className}
    action={action ?? <Link to="/conciliacoes" className="text-sm font-medium text-brand underline underline-offset-4">Ir para Conciliações</Link>}>
    {children ?? "O endereço não corresponde a nenhuma área do sistema."}
  </StateFrame>;
}

/** SPEC 06A: usuário sem vínculo com nenhuma raiz. O servidor recusa o resto com 404; aqui só a explicação e a saída. */
export function NoCompanyState({ children, action, embedded, className }: {
  children?: ReactNode; action?: ReactNode; embedded?: boolean; className?: string;
}) {
  return <StateFrame icon={<Lock size={18} />} title={NO_COMPANY_TITLE} role="status" embedded={embedded} className={className}
    action={action}>{children}</StateFrame>;
}

/** Capacidade ainda não construída: rótulo honesto, sem simulação. */
export function CapabilityNotice({ id, className }: { id: PendingId; className?: string }) {
  return <p className={cn("m-0 flex gap-2 text-[13px] text-muted-foreground", className)}>
    <Ban size={14} aria-hidden className="mt-0.5 shrink-0" /><span><span className="font-medium text-foreground">{PENDING[id].title}.</span> {PENDING[id].text}</span>
  </p>;
}

/**
 * Lista de capacidades indisponíveis.
 * - `variant="box"` (padrão): caixa solta com filete sólido (o tracejado é exclusivo de Demonstração).
 * - `variant="rule"`: dentro de outra superfície; só um filete de borda a borda no topo (sem caixa dentro de caixa).
 * - `collapsible`: `<details>` fechado com a contagem no resumo; automático acima de 4 itens.
 */
export function PendingList({ ids, title = "Ainda não disponível", variant = "box", collapsible, className }: {
  ids: PendingId[]; title?: string; variant?: "box" | "rule"; collapsible?: boolean; className?: string;
}) {
  const list = <ul className="m-0 grid list-none gap-1.5 p-0">{ids.map((id) => <li key={id}><CapabilityNotice id={id} /></li>)}</ul>;
  if (collapsible ?? ids.length > 4) {
    return <details className={cn("group rounded-surface border border-regua bg-folha", className)}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-gutter text-sm font-semibold [&::-webkit-details-marker]:hidden">
        <ChevronRight size={16} aria-hidden className="shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none" />
        <span>{title} · <span className="tabular">{ids.length}</span></span>
      </summary>
      <div className="border-t border-regua px-gutter py-3">{list}</div>
    </details>;
  }
  return <div className={cn(variant === "rule" ? "-mx-gutter border-t border-regua px-gutter pt-3" : "rounded-surface border border-regua-forte px-gutter py-3", className)}>
    <p className="m-0 mb-2 text-[13px] font-semibold">{title}</p>
    {list}
  </div>;
}
