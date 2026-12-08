import type { ReactNode } from "react";

export function PageHeader({ title, description, badges, actions }: {
  title: string; description?: ReactNode; badges?: ReactNode; actions?: ReactNode;
}) {
  return <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h1 className="m-0 text-xl font-semibold tracking-[-0.02em] md:text-2xl md:leading-8">{title}</h1>
        {badges}
      </div>
      {description && <p className="mt-1 mb-0 max-w-[100ch] text-sm text-muted-foreground">{description}</p>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
  </div>;
}
