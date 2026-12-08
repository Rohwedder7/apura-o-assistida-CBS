import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { buildView, dashboardSchema, type DemoView } from "@/lib/demo";
import { type Resource, useResource } from "@/lib/use-resource";

type DemoScope = Resource<DemoView>;
const Context = createContext<DemoScope | null>(null);

/**
 * Carrega a demonstração uma vez por sessão, só depois da primeira rota fiscal. Fica dentro da árvore autenticada:
 * logout ou 401 desmontam o provider e limpam os dados.
 */
export function DemoScopeProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const [started, setStarted] = useState(active);
  useEffect(() => { if (active) setStarted(true); }, [active]);
  const resource = useResource((signal) => api("GET", "/demo/dashboard", dashboardSchema, undefined, signal).then(buildView), [], started || active);
  return <Context.Provider value={resource}>{children}</Context.Provider>;
}

export function useDemoScope(): DemoScope {
  const value = useContext(Context);
  if (!value) throw new Error("useDemoScope fora do DemoScopeProvider");
  return value;
}
