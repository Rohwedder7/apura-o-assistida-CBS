import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { ApiError } from "@/lib/api";

export type Resource<T> = {
  data: T | undefined;
  error: ApiError | undefined;
  loading: boolean;
  retry(): void;
  setData: Dispatch<SetStateAction<T | undefined>>;
};

/** Carga cancelável com nova tentativa. `enabled=false` não dispara requisição (rota restrita, escopo ausente). */
export function useResource<T>(load: (signal: AbortSignal) => Promise<T>, deps: readonly unknown[], enabled = true): Resource<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<ApiError>();
  const [loading, setLoading] = useState(enabled);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) { setLoading(false); return; }
    const controller = new AbortController();
    setError(undefined);
    setLoading(true);
    load(controller.signal)
      .then((result) => { setData(result); setLoading(false); })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        setError(failure instanceof ApiError ? failure : new ApiError(0, "Falha ao carregar."));
        setLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, attempt, enabled]);
  return { data, error, loading, retry: () => setAttempt((value) => value + 1), setData };
}
