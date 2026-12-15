import type { ReactNode } from "react";
import { Brand } from "@/components/brand";

const highlights = [
  ["Valores exatos", "Débitos e créditos em decimal, sem arredondar."],
  ["Cobertura explícita", "Ausência só é divergência quando a janela está completa."],
  ["Acesso por perfil", "Administradores gerenciam empresas, credenciais e usuários; operadores consultam."],
] as const;

export function AuthLayout({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return <div className="grid min-h-dvh bg-folha text-tinta lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
    <aside aria-label="Sobre o produto" className="hidden flex-col justify-between border-r border-regua bg-mesa p-12 lg:flex">
      <Brand />
      <div className="max-w-lg">
        <p className="m-0 text-2xl leading-8 font-semibold tracking-[-0.02em]">Conciliação da CBS com cobertura à vista.</p>
        <p className="mt-3 mb-0 text-sm leading-relaxed text-tinta-2">Compare o que a Receita apurou com o que o SAP registrou, e entenda cada diferença.</p>
      </div>
      <dl className="m-0 grid border-t border-regua">
        {highlights.map(([heading, text]) => <div key={heading} className="grid gap-1 border-b border-regua py-3 xl:grid-cols-[11rem_1fr] xl:gap-4">
          <dt className="text-sm font-semibold">{heading}</dt>
          <dd className="m-0 text-sm text-muted-foreground">{text}</dd>
        </div>)}
      </dl>
    </aside>
    <main className="grid place-items-center p-5 sm:p-10">
      <div className="w-full max-w-[400px]">
        <Brand className="mb-8 lg:hidden" />
        <h1 className="m-0 text-xl leading-tight font-semibold tracking-[-0.02em] md:text-2xl">{title}</h1>
        <p className="mt-1 mb-6 text-sm text-muted-foreground">{description}</p>
        {children}
      </div>
    </main>
  </div>;
}
