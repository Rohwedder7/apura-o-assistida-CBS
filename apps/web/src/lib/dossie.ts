import { ApiError, download, saveBlob } from "./api.ts";

/**
 * Exportação da execução aberta em XLSX (SPEC 05B-1). Lógica pura e testável; o .tsx só dispõe.
 *
 * - O servidor monta, confere e audita o arquivo; a tela só o entrega. Recusa ou falha nunca entrega arquivo.
 * - Pedido cancelado (outra execução aberta) devolve undefined: o arquivo que chegar depois é descartado.
 */
export type Alvo = { runId: string; raiz: string; pa: string };
export type Estado = { kind: "ocioso" } | { kind: "gerando" } | { kind: "pronto"; arquivo: string } | { kind: "erro"; error: ApiError };

export async function exportar({ runId, raiz, pa }: Alvo, signal: AbortSignal): Promise<Estado | undefined> {
  const query = new URLSearchParams({ environment: "demo", baseCnpj: raiz });
  try {
    const { blob, filename } = await download(`/v1/conciliacoes/${runId}/exportacao?${query}`,
      `execucao-${pa}-${runId.slice(0, 8)}.xlsx`, signal);
    if (signal.aborted) return undefined;
    saveBlob(blob, filename);
    return { kind: "pronto", arquivo: filename };
  } catch (falha) {
    if (signal.aborted) return undefined;
    return { kind: "erro", error: falha instanceof ApiError ? falha : new ApiError(0, "Falha ao gerar o arquivo. Tente novamente.") };
  }
}
