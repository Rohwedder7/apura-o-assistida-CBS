import { useId, useState } from "react";
import { z } from "zod";
import { ErrorState, LoadingState, EmptyState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { Select } from "@/components/ui/input";
import { type Acessos, acessosSchema, api, ApiError, type Papel, type User } from "@/lib/api";
import { formatRaiz, planoDeAcesso, type Escolha } from "@/lib/acessos";
import { useResource } from "@/lib/use-resource";
import { Modal } from "@/pages/reports/detail-drawer";

/**
 * SPEC 06A · "Gerenciar acesso": `<dialog>` nativo (mesmo `Modal` do diálogo de colunas), uma linha por raiz cadastrada
 * com Sem acesso, Leitura ou Operação. Salvar envia só o que mudou (PUT/DELETE por raiz); o servidor grava a trilha e
 * vale na próxima requisição da pessoa. O foco volta ao botão que abriu.
 */
export function AccessDialog({ user, open, onDismiss, onSaved }: {
  user: User | undefined; open: boolean; onDismiss(): void; onSaved(): void;
}) {
  return <Modal open={open} onDismiss={onDismiss} headingId="acesso-heading"
    title={user ? `Acesso de ${user.name}` : "Acesso"}
    description="Leitura consulta e exporta; Operação também sincroniza, importa e concilia. Vale na próxima ação da pessoa.">
    {open && user && <Editor key={user.id} user={user} onSaved={onSaved} />}
  </Modal>;
}

function Editor({ user, onSaved }: { user: User; onSaved(): void }) {
  const acessos = useResource((signal) => api("GET", "/v1/acessos", acessosSchema, undefined, signal), []);
  if (acessos.loading && !acessos.data) return <LoadingState label="Carregando empresas" lines={3} />;
  if (acessos.error) return <ErrorState error={acessos.error} onRetry={acessos.retry} embedded />;
  if (!acessos.data) return null;
  if (acessos.data.empresas.length === 0) {
    return <EmptyState embedded title="Nenhuma empresa cadastrada">Cadastre a empresa em Empresas para conceder acesso.</EmptyState>;
  }
  return <Form user={user} data={acessos.data} onSaved={() => { acessos.retry(); onSaved(); }} />;
}

const ESCOLHAS: { value: Escolha; label: string }[] = [
  { value: "SEM", label: "Sem acesso" }, { value: "LEITURA", label: "Leitura" }, { value: "OPERACAO", label: "Operação" },
];

function Form({ user, data, onSaved }: { user: User; data: Acessos; onSaved(): void }) {
  const inicial = Object.fromEntries(data.empresas.map((empresa) => [empresa.baseCnpj,
    (data.vinculos.find((v) => v.userId === user.id && v.baseCnpj === empresa.baseCnpj)?.papel ?? "SEM") as Escolha]));
  const [escolhas, setEscolhas] = useState<Record<string, Escolha>>(inicial);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: "success" | "error"; text: string; correlationId?: string }>();
  const baseId = useId();
  const plano = planoDeAcesso(inicial, escolhas);

  async function salvar() {
    if (busy || plano.length === 0) return;
    setBusy(true); setResult(undefined);
    try {
      for (const passo of plano) {
        const path = `/v1/acessos/${encodeURIComponent(user.id)}/${encodeURIComponent(passo.baseCnpj)}`;
        if (passo.papel === "SEM") await api("DELETE", path, z.undefined());
        else await api("PUT", path, z.unknown(), { papel: passo.papel satisfies Papel });
      }
      setResult({ tone: "success", text: `${plano.length} alteração(ões) salva(s).` });
      onSaved();
    } catch (failure) {
      const error = failure instanceof ApiError ? failure : new ApiError(0, "Não foi possível salvar o acesso.");
      setResult({ tone: "error", text: error.message, correlationId: error.correlationId });
    } finally { setBusy(false); }
  }

  return <div className="grid gap-3">
    <ul className="m-0 grid list-none gap-0 divide-y divide-regua border-y border-regua p-0" aria-label="Empresas por raiz do CNPJ">
      {data.empresas.map((empresa) => {
        const id = `${baseId}-${empresa.baseCnpj}`;
        return <li key={empresa.baseCnpj} className="grid gap-2 py-2.5 sm:grid-cols-[minmax(0,1fr)_10rem] sm:items-center">
          <label htmlFor={id} className="min-w-0 text-sm">
            <span className="block font-mono font-medium tabular-nums">{formatRaiz(empresa.baseCnpj)}</span>
            <span className="block break-words text-[13px] text-muted-foreground">{empresa.razoes.join(" · ")}</span>
          </label>
          <Select id={id} value={escolhas[empresa.baseCnpj]} disabled={busy}
            onChange={(event) => setEscolhas({ ...escolhas, [empresa.baseCnpj]: event.target.value as Escolha })}>
            {ESCOLHAS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </Select>
        </li>;
      })}
    </ul>
    <div aria-live="polite">
      {result?.tone === "success" && <Alert tone="success">{result.text}</Alert>}
    </div>
    {result?.tone === "error" && <Alert>{result.text}{result.correlationId &&
      <span className="mt-1 block text-[13px] text-tinta-2">Protocolo para suporte: <code className="font-mono">{result.correlationId}</code></span>}</Alert>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="m-0 text-[13px] text-muted-foreground" id={`${baseId}-resumo`}>
        {plano.length ? `${plano.length} alteração(ões) a salvar.` : "Nenhuma alteração."}
      </p>
      <Button onClick={salvar} aria-disabled={busy || plano.length === 0 || undefined} aria-describedby={`${baseId}-resumo`}>
        {busy ? "Salvando…" : "Salvar acesso"}
      </Button>
    </div>
  </div>;
}
