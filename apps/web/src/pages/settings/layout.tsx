import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { useAuth } from "@/lib/auth";
import { Link, usePath } from "@/lib/router";
import { isCurrent, navItems } from "@/lib/routes";
import { cn } from "@/lib/utils";

/** Cabeçalho comum das configurações; abaixo de lg (sem sidebar) mostra a subnavegação filtrada pelo perfil. */
export function SettingsLayout({ title, description, actions, children }: {
  title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  const { session } = useAuth();
  const path = usePath();
  const role = session.status === "authenticated" ? session.user.role : "OPERADOR";
  const items = navItems(role).find((item) => item.children)?.children ?? [];
  return <>
    <nav aria-label="Configurações" className="-mx-4 mb-4 overflow-x-auto border-b border-regua px-4 md:-mx-6 md:px-6 lg:hidden">
      <ul className="m-0 flex list-none gap-1 p-0">
        {items.map((item) => {
          const current = isCurrent(item.to, path);
          return <li key={item.to}><Link to={item.to} aria-current={current ? "page" : undefined}
            className={cn("-mb-px inline-flex min-h-11 items-center border-b-2 px-3 text-sm whitespace-nowrap",
              current ? "border-tinta font-semibold text-tinta" : "border-transparent text-muted-foreground hover:text-tinta")}>
            {item.label}</Link></li>;
        })}
      </ul>
    </nav>
    <PageHeader title={title} description={description} actions={actions} />
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">{children}</div>
  </>;
}
