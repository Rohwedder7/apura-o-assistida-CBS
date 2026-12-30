import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { statusView } from "@/lib/conciliacoes";
import { type Alvo, type Estado, exportar } from "@/lib/dossie";

/**
 * SPEC 05B-1: baixa a execução aberta em XLSX; com `situacao` (05B-2), só os resultados dela. Quem usa passa `key` por escopo,
 * execução e situação: trocar qualquer um desmonta e cancela o pedido. Depois de um erro, o mesmo botão tenta de novo e o foco não sai dele.
 */
export function ExportarExecucao(alvo: Alvo) {
  const [estado, setEstado] = useState<Estado>({ kind: "ocioso" });
  const pedido = useRef<AbortController>(undefined);
  const { situacao } = alvo;
  const gerando = estado.kind === "gerando";
  useEffect(() => () => pedido.current?.abort(), []);

  async function gerar() {
    if (gerando) return;
    const atual = new AbortController();
    pedido.current = atual;
    setEstado({ kind: "gerando" });
    const proximo = await exportar(alvo, atual.signal);
    if (proximo) setEstado(proximo);
  }

  return <div className="border-b border-regua px-gutter py-3">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button variant="outline" onClick={gerar} aria-disabled={gerando || undefined} aria-describedby="exportar-execucao-dica">
        <Download size={14} aria-hidden />Exportar {situacao ? statusView(situacao).label : "execução"} (XLSX)</Button>
      <span id="exportar-execucao-dica" className="text-[13px] text-muted-foreground">
        {situacao ? "Só os resultados desta situação, com os itens, as justificativas aceitas e o contexto da execução."
          : "Todos os resultados e itens, as justificativas aceitas e o contexto da execução."}</span>
    </div>
    <div aria-live="polite">
      {gerando && <p role="status" className="m-0 mt-2 text-[13px]">Gerando o arquivo no servidor…</p>}
      {estado.kind === "pronto" && <Alert tone="success" className="mt-2">
        Arquivo gerado: <span className="font-mono [overflow-wrap:anywhere]">{estado.arquivo}</span>. Não é aprovação fiscal.</Alert>}
    </div>
    {estado.kind === "erro" && <ErrorState className="mt-2" title="Não foi possível exportar a execução" error={estado.error} />}
  </div>;
}
