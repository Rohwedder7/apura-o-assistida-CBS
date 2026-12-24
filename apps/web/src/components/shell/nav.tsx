import { Activity, Building2, FileSpreadsheet, FileText, KeyRound, Landmark, LayoutDashboard, ListChecks, type LucideIcon, Plug, RefreshCw, Scale, Settings, Users } from "lucide-react";
import type { Role } from "@/lib/permissions";
import { Link, usePath } from "@/lib/router";
import { isCurrent, type NavItem, navItems } from "@/lib/routes";
import { cn } from "@/lib/utils";

const ICONS: Record<NavItem["icon"], LucideIcon> = {
  conciliacoes: Scale, sincronizacoes: RefreshCw, importacoes: FileSpreadsheet, execucoes: ListChecks, relatorios: FileText, dashboards: LayoutDashboard, receita: Landmark, configuracoes: Settings,
  empresas: Building2, chaves: KeyRound, conexao: Plug, usuarios: Users, sistema: Activity,
};

/**
 * `rail` (recolhida) e `lateral` (expandida sobre o conteúdo) têm a mesma geometria: item de 44 px, ícone de 18 px com
 * centro em x = 36 e cabeçalho de grupo na mesma caixa; ao expandir nada muda de lugar, só o rótulo aparece.
 * `drawer` é o menu do <dialog> abaixo de 1024 px, inalterado.
 */
export type NavVariant = "rail" | "lateral" | "drawer";

function GroupHeading({ item, variant, within }: { item: NavItem; variant: NavVariant; within: boolean }) {
  const Icon = ICONS[item.icon];
  if (variant === "drawer") {
    return <p className={cn("m-0 mt-4 mb-1 flex items-center gap-2.5 px-3 text-[13px] font-semibold", within ? "text-tinta" : "text-muted-foreground")}>
      <Icon size={16} aria-hidden />{item.label}
    </p>;
  }
  // Mesma caixa (h-8, mt-2, mb-1) nos dois estados: filete no trilho, texto na lateral; o nome do grupo sempre existe.
  return <p className={cn("m-0 mt-2 mb-1 flex h-8 items-center", variant === "lateral" && "pl-[15px] text-[13px] font-semibold",
    variant === "lateral" && (within ? "text-tinta" : "text-muted-foreground"))}>
    {variant === "rail" && <span aria-hidden className="ml-2 w-8 border-t border-regua" />}
    <span className={variant === "rail" ? "sr-only" : "truncate"}>{item.label}</span>
  </p>;
}

function Item({ item, path, depth, variant, onNavigate }: {
  item: NavItem; path: string; depth: 0 | 1; variant: NavVariant; onNavigate?: () => void;
}) {
  const Icon = ICONS[item.icon];
  const exact = item.children ? false : isCurrent(item.to, path);
  const within = item.children ? isCurrent(item.to, path) : false;
  const drawer = variant === "drawer";
  return <li>
    {item.children
      ? <GroupHeading item={item} variant={variant} within={within} />
      : <Link to={item.to} aria-current={exact ? "page" : undefined} onClick={onNavigate}
          className={cn(
            "flex items-center gap-2.5 text-sm text-tinta-2 no-underline transition-colors",
            drawer && "min-h-9 rounded-pill px-3 pointer-coarse:min-h-11",
            drawer && depth === 1 && "pl-9",
            // Trilho: 48×44 centrado (raio de controle, senão a pílula vira círculo). Lateral: pílula de largura total.
            variant === "rail" && "min-h-11 w-12 justify-center rounded-control",
            variant === "lateral" && "min-h-11 w-full rounded-pill pr-3 pl-[15px]",
            !exact && "hover:bg-folha hover:text-tinta",
            exact && "bg-primary font-semibold text-primary-foreground hover:bg-primary-hover focus-visible:outline-tinta",
            // Em forced-colors o fundo do ativo sumiria; Highlight mantém a indicação visual além do aria-current.
            exact && "forced-colors:forced-color-adjust-none forced-colors:bg-[Highlight] forced-colors:text-[HighlightText]",
          )}>
          {(!drawer || depth === 0) && <Icon size={drawer ? 16 : 18} aria-hidden className="shrink-0" />}
          <span className={variant === "rail" ? "sr-only" : "truncate"}>{item.label}</span>
        </Link>}
    {item.children && <ul className="m-0 grid list-none gap-0.5 p-0">
      {item.children.map((child) => <Item key={child.to} item={child} path={path} depth={1} variant={variant} onNavigate={onNavigate} />)}
    </ul>}
  </li>;
}

export function Nav({ role, variant, onNavigate }: { role: Role; variant: NavVariant; onNavigate?: () => void }) {
  const path = usePath();
  return <ul className="m-0 grid list-none gap-0.5 p-0">
    {navItems(role).map((item) => <Item key={item.to} item={item} path={path} depth={0} variant={variant} onNavigate={onNavigate} />)}
  </ul>;
}
