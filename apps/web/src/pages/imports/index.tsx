import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Panel } from "@/components/ui/card";
import { ApiError, saveBlob } from "@/lib/api";
import { baixarModeloSap, COLUNAS_MODELO, lerImportacaoUrl, REGRAS_MODELO } from "@/lib/importacao-sap";
import { useSearch } from "@/lib/router";
import { EnvioPanel } from "./envio";
import { PreviaImportacao } from "./previa";

type Status = { kind: "idle" } | { kind: "loading" } | { kind: "done"; filename: string } | { kind: "error"; error: ApiError };

/** Importação SAP (SPEC 03C · F1 e F3): arquivo modelo, envio, prévia e erros. A confirmação do lote é da F4. */
export default function ImportsPage() {
  const { raiz, importId } = lerImportacaoUrl(useSearch());
  const [enviado, setEnviado] = useState<string>();
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const loading = status.kind === "loading";
  const baixar = async () => {
    if (loading) return;
    const abort = new AbortController();
    controller.current = abort;
    setStatus({ kind: "loading" });
    try {
      const { blob, filename } = await baixarModeloSap(abort.signal);
      if (abort.signal.aborted) return;
      saveBlob(blob, filename);
      setStatus({ kind: "done", filename });
    } catch (error) {
      if (abort.signal.aborted) return;
      setStatus({ kind: "error", error: error instanceof ApiError ? error : new ApiError(0, "Falha ao baixar o arquivo.") });
    }
  };

  return <>
    <PageHeader title="Importação SAP" description="Baixe a planilha modelo, preencha uma linha por nota fiscal, envie o arquivo e confira a prévia." />
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <Alert tone="warning">
        Envie só arquivos com dados fictícios. O uso com notas reais ainda não foi liberado.
      </Alert>
      <Panel title="Arquivo modelo" headingId="modelo-heading"
        description="Planilha Excel (.xlsx) com a aba NFe para preencher e a aba Instruções com regras e exemplos fictícios.">
        <div>
          <Button onClick={baixar} aria-disabled={loading || undefined}>
            <Download size={14} aria-hidden />{loading ? "Baixando…" : "Baixar modelo"}
          </Button>
          <div aria-live="polite">
            {status.kind === "done" && <Alert tone="success" className="mt-3">Arquivo baixado: <span className="font-mono break-all">{status.filename}</span>.</Alert>}
          </div>
          {status.kind === "error" && <ErrorState className="mt-3" title="Não foi possível baixar o modelo" error={status.error} onRetry={baixar} />}
        </div>
      </Panel>
      <EnvioPanel raiz={raiz} onEnviado={setEnviado} />
      {raiz && importId && <PreviaImportacao key={`${raiz}|${importId}`} raiz={raiz} importId={importId} focar={enviado === importId} />}
      <Panel title="Colunas da aba NFe" headingId="colunas-heading" bodyClassName="p-0">
        <dl className="m-0">
          {COLUNAS_MODELO.map((coluna) => <div key={coluna.nome}
            className="grid gap-x-4 gap-y-1 border-b border-regua px-gutter py-2.5 last:border-b-0 sm:grid-cols-[12rem_minmax(0,1fr)]">
            <dt className="text-sm font-semibold">{coluna.nome}</dt><dd className="m-0 text-sm text-tinta-2">{coluna.texto}</dd>
          </div>)}
        </dl>
      </Panel>
      <Panel title="Regras do arquivo" headingId="regras-heading">
        <ul className="m-0 grid list-disc gap-1.5 pl-5 text-sm text-tinta-2">{REGRAS_MODELO.map((regra) => <li key={regra}>{regra}</li>)}</ul>
      </Panel>
    </div>
  </>;
}
