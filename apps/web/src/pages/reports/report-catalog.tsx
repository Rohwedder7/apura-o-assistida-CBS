import { Ban } from "lucide-react";
import { DemoBadge } from "@/components/demo-mark";
import { Badge } from "@/components/ui/card";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";

type Entry = { name: string; description: string; state: "disponivel" | "demo" | "indisponivel"; dependency?: string; to?: string };

const ENTRIES: Entry[] = [
  { name: "Cobertura da Receita e do SAP", state: "disponivel", description: "Situação da cobertura por escopo, com motivos, bloqueio e hash da evidência. Leitura do banco, sem chamar a Receita." },
  { name: "Conciliação por documento", state: "demo", to: "/conciliacoes", description: "Receita × SAP por chave, com ponte de totais. Hoje é uma prévia com dados sintéticos fixos.", dependency: "Motor de conciliação real: SPEC 04A." },
  { name: "Dossiê de fechamento", state: "indisponivel", description: "Pacote auditável do período: cobertura, conciliação, tratativas e evidências.", dependency: "Depende das SPECs 04D e 05B." },
  { name: "Créditos por estágio", state: "demo", to: "/relatorios?visao=creditos", description: "Apurado, apropriado pela Receita, a apropriar, suspenso, inapropriável, prescrito, utilizado e saldo credor, por documento. Prévia sobre cenário sintético (SPEC 05H).", dependency: "Dados reais: upload SAP e leitura dos fatos persistidos (ver SPEC 05H)." },
  { name: "Débitos e saldo", state: "demo", to: "/relatorios?visao=debitos", description: "Débito apurado, extinto, suspenso e saldo devedor; saldo do período com devedor e credor separados. Prévia sobre cenário sintético (SPEC 05H).", dependency: "Dados reais: upload SAP e leitura dos fatos persistidos (ver SPEC 05H)." },
  { name: "Pagamentos", state: "indisponivel", description: "Conciliação de pagamentos e DARF com débitos apurados.", dependency: "Depende da SPEC 04C." },
  { name: "Tratativas", state: "indisponivel", description: "Divergências com causa, responsável e prazo.", dependency: "Depende da SPEC 04D." },
];

/** Indisponível não tem controle: selo, descrição e dependência em texto. Só o que abre algo real tem link. */
function Item({ entry }: { entry: Entry }) {
  const action = entry.state === "disponivel"
    ? <a href="#cobertura-heading" className="text-[13px] font-medium text-brand underline underline-offset-4">Ver acima</a>
    : entry.state === "demo" && entry.to
      ? <Link to={entry.to} className="text-[13px] font-medium text-brand underline underline-offset-4">Abrir prévia</Link>
      : null;
  return <li className={cn("grid gap-2 border-b border-regua px-gutter py-3 last:border-b-0", action && "sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-6")}>
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={cn("m-0 text-sm font-semibold", entry.state === "indisponivel" && "text-tinta-2")}>{entry.name}</h3>
        {entry.state === "disponivel" && <Badge tone="success">Disponível</Badge>}
        {entry.state === "demo" && <DemoBadge label="Prévia de demonstração" />}
        {entry.state === "indisponivel" && <Badge tone="neutral"><Ban size={12} aria-hidden />Indisponível</Badge>}
      </div>
      <p className="m-0 mt-1 max-w-[70ch] text-[13px] text-muted-foreground">{entry.description}</p>
      {entry.dependency && <p className="m-0 mt-0.5 text-[13px] text-muted-foreground">{entry.dependency}</p>}
    </div>
    {action && <div>{action}</div>}
  </li>;
}

export function ReportCatalog() {
  return <ul className="m-0 list-none p-0">{ENTRIES.map((entry) => <Item key={entry.name} entry={entry} />)}</ul>;
}
