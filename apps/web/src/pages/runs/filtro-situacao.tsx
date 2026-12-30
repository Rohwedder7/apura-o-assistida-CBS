import type { ReactNode } from "react";
import { CircleHelp } from "lucide-react";
import { STATUS_STYLE } from "@/components/status-badge";
import { type Indicador, type ResumoFiltro, statusView, type StatusRun } from "@/lib/conciliacoes";
import { formatMoney, formatSignedMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { chip, pressedChip } from "@/pages/reconciliations/status-filter";

const grupos = (quantidade: number) => `${quantidade} ${quantidade === 1 ? "grupo" : "grupos"}`;
const valor = (texto: string | null) => texto === null ? "Não informado" : formatMoney(texto);

/**
 * SPEC 05B-2: as contagens da execução por situação, que também filtram a lista e o arquivo. `resumo` ausente = a página
 * em memória ainda é de outro filtro: nenhuma soma aparece.
 */
export function FiltroSituacao({ total, itens, situacao, resumo, onChange }: {
  total: number; itens: Indicador[]; situacao?: StatusRun; resumo?: ResumoFiltro; onChange(situacao: StatusRun | undefined): void;
}) {
  return <div className="grid gap-3 border-b border-regua px-gutter py-3">
    <div role="group" aria-label="Filtrar os resultados por situação" className="flex flex-wrap gap-1.5">
      <Chip pressed={situacao === undefined} onClick={() => onChange(undefined)} quantidade={total}>Todas</Chip>
      {itens.map(({ status, quantidade }) => {
        const pressed = status === situacao;
        const { situacao: selo, label } = statusView(status);
        const Icon = selo ? STATUS_STYLE[selo].icon : CircleHelp;
        return <Chip key={status} pressed={pressed} onClick={() => onChange(pressed ? undefined : status)} quantidade={quantidade}>
          <Icon size={14} aria-hidden style={{ color: pressed || !selo ? "currentColor" : STATUS_STYLE[selo].fill }} />{label}
        </Chip>;
      })}
    </div>
    {resumo && resumo.grupos > 0 && <dl className="m-0 flex flex-wrap gap-x-6 gap-y-2 text-sm">
      <Soma termo="Quantidade">{grupos(resumo.grupos)}</Soma>
      {resumo.somas === null
        ? <Soma termo="Somas">Não somado: esta situação fica fora da ponte.</Soma>
        : <>
          <Soma termo="Receita">{valor(resumo.somas.receita)}</Soma>
          <Soma termo="SAP">{valor(resumo.somas.sap)}</Soma>
          <Soma termo="Efeito na ponte">{formatSignedMoney(resumo.somas.efeito)}</Soma>
        </>}
    </dl>}
    {resumo !== undefined && resumo.fora > 0 && <p className="m-0 text-[13px] text-muted-foreground tabular">
      As somas não incluem {grupos(resumo.fora)} fora da ponte: cobertura pendente, ambíguo ou não comparável.</p>}
  </div>;
}

function Chip({ pressed, quantidade, onClick, children }: { pressed: boolean; quantidade: number; onClick(): void; children: ReactNode }) {
  return <button type="button" aria-pressed={pressed} onClick={onClick}
    className={cn(chip, pressed ? pressedChip : "border-input bg-folha hover:bg-mesa")}>
    {children} <span className="tabular opacity-80">{quantidade}</span>
  </button>;
}

function Soma({ termo, children }: { termo: string; children: ReactNode }) {
  return <div className="grid gap-0.5"><dt className="text-[13px] text-muted-foreground">{termo}</dt><dd className="m-0 tabular">{children}</dd></div>;
}
