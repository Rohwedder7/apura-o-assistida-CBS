import { useRef, useState } from "react";
import { Download, Lock } from "lucide-react";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { ApiError } from "@/lib/api";
import { erroRelatorio, describeRelFilters, EXPORT_BLOCKED_TEXT, exportRelatorio, type RelState, VISAO_LABEL } from "@/lib/relatorios";
import { Modal } from "./detail-drawer";

type Status = { kind: "idle" } | { kind: "exporting"; formato: "csv" | "xlsx" } | { kind: "done"; filename: string } | { kind: "error"; error: ApiError };

/**
 * Exportação (SPEC 05J · F3): o servidor gera o arquivo com o mesmo recorte, indicador e ordenação da tela, sem página.
 * Fora da demonstração o botão fica `aria-disabled` com o motivo em texto visível (o servidor também recusa, 403).
 */
export function ExportMenu({ state, permitida, motivo }: { state: RelState; permitida: boolean | undefined; motivo?: string }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const controller = useRef<AbortController | null>(null);
  // SPEC 05L: visões sem exportação (Caixa, APIs) desabilitam com o motivo próprio; a exportação real desligada (06A) também.
  const blocked = permitida === false || motivo !== undefined;
  const blockedText = motivo ?? EXPORT_BLOCKED_TEXT;

  const run = async (formato: "csv" | "xlsx") => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setStatus({ kind: "exporting", formato });
    try {
      const { blob, filename } = await exportRelatorio(state, formato, abort.signal);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setStatus({ kind: "done", filename });
    } catch (error) {
      if (abort.signal.aborted) return;
      setStatus({ kind: "error", error: error instanceof ApiError ? error : new ApiError(0, "Falha ao gerar o arquivo.") });
    }
  };
  const filtros = describeRelFilters(state);
  const exporting = status.kind === "exporting";

  return <div className="grid justify-items-end gap-1">
    <Button variant="outline" aria-disabled={blocked || undefined} aria-describedby={blocked ? "exportacao-bloqueada" : undefined}
      onClick={() => { if (!blocked) { setStatus({ kind: "idle" }); setOpen(true); } }}>
      {blocked ? <Lock size={14} aria-hidden /> : <Download size={14} aria-hidden />}Exportar
    </Button>
    {blocked && <p id="exportacao-bloqueada" className="m-0 max-w-[22rem] text-right text-xs text-muted-foreground">{blockedText}</p>}
    <Modal open={open} onDismiss={() => { controller.current?.abort(); setOpen(false); }} headingId="exportar-heading" title="Exportar relatório"
      description={`${VISAO_LABEL[state.visao]} · ${filtros.length ? `filtros: ${filtros.join(", ")}` : "período completo"}${state.indicador ? " · só a composição do indicador" : ""}. Todas as páginas e todas as colunas da visão.`}>
      <div className="grid gap-3 text-sm">
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => !exporting && run("xlsx")} aria-disabled={exporting || undefined} aria-describedby="exportar-xlsx-dica">{exporting && status.formato === "xlsx" ? "Gerando XLSX…" : "Baixar XLSX (Excel)"}</Button>
          <Button variant="outline" onClick={() => !exporting && run("csv")} aria-disabled={exporting || undefined} aria-describedby="exportar-csv-dica">{exporting && status.formato === "csv" ? "Gerando CSV…" : "Baixar CSV"}</Button>
        </div>
        <p id="exportar-xlsx-dica" className="m-0 text-[13px] text-muted-foreground">XLSX: chave, CNPJ e valores como texto, com a aba “Contexto” (ambiente, matriz, PA, corte, cobertura, filtros e aprovação fiscal).</p>
        <p id="exportar-csv-dica" className="m-0 text-[13px] text-muted-foreground">CSV: UTF-8, separador “;” e vírgula decimal. Ao abrir o CSV direto no Excel, a chave de 44 dígitos pode virar número e perder dígitos; prefira o XLSX ou importe a coluna como texto.</p>
        <div aria-live="polite">
          {exporting && <p role="status" className="m-0 text-[13px]">Gerando o arquivo no servidor…</p>}
          {status.kind === "done" && <Alert tone="success">Arquivo gerado: <span className="font-mono">{status.filename}</span>.</Alert>}
        </div>
        {status.kind === "error" && (status.error.code === "EXPORTACAO_REAL_DESLIGADA"
          ? <Alert tone="warning">{EXPORT_BLOCKED_TEXT}</Alert>
          : <ErrorState {...erroRelatorio(status.error, status.error.code === "EXPORTACAO_ACIMA_DO_LIMITE" ? "Recorte acima do limite de exportação" : "Não foi possível exportar")} />)}
      </div>
    </Modal>
  </div>;
}
