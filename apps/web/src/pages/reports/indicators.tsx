import type { ReactNode } from "react";
import { ChevronRight, Clock } from "lucide-react";
import { formatInstant } from "@/lib/coverage";
import { formatPa } from "@/lib/demo";
import {
  FONTE_LABEL, type IndicadorResumo, type RelState, RESSALVA_LABEL, type Resumo, SITUACOES_APROPRIACAO, SITUACOES_APURACAO,
  situacaoLabel, valueText,
} from "@/lib/relatorios";
import { cn } from "@/lib/utils";
import { SaldoLiquidoBlock } from "./saldo-liquido";

const GRUPO_CREDITO: [string, string][] = [
  ["apuracao", "Apuração"], ["apropriacao", "Apropriação"], ["utilizacao", "Utilização"], ["nao_utilizado", "Não utilizado"],
];

export function Tile({ item, pressed, onSelect }: { item: IndicadorResumo; pressed: boolean; onSelect(id: string): void }) {
  const docs = item.documentos === 1 ? "1 documento" : `${item.documentos} documentos`;
  return <button type="button" aria-pressed={pressed} onClick={() => onSelect(item.id)}
    className={cn("grid min-h-11 cursor-pointer content-start gap-0.5 bg-folha px-gutter py-2.5 text-left transition-colors hover:bg-mesa motion-reduce:transition-none",
      pressed && "bg-selected hover:bg-selected forced-colors:outline forced-colors:outline-[3px]")}>
    <span className="text-[13px] font-medium text-tinta-2">{item.rotulo}</span>
    <span className={cn("tabular text-lg leading-7 font-semibold", item.valor === null && "text-base font-medium text-muted-foreground")}>{valueText(item.valor)}</span>
    <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
      <span className="tabular">{docs}</span><span aria-hidden>·</span><span>{FONTE_LABEL[item.fonte]}</span>
      {item.omitidosZero > 0 && <><span aria-hidden>·</span><span><span className="tabular">{item.omitidosZero}</span> {item.omitidosZero === 1 ? "zero por omissão" : "zeros por omissão"}</span></>}
    </span>
    {(item.parcial || item.ressalvas.length > 0) && <span className="flex flex-wrap items-center gap-x-2 text-xs">
      {item.parcial && <span className="inline-flex items-center gap-1 text-tinta-2"><Clock size={12} aria-hidden />Cobertura pendente</span>}
      {item.ressalvas.length > 0 && <span className="text-warning">Com ressalva</span>}
    </span>}
  </button>;
}

function Grid({ items, state, onSelect }: { items: IndicadorResumo[]; state: RelState; onSelect(id: string): void }) {
  // Filetes de 1 px pelo vão da grade; células vazias completam a última linha em Folha (sem bloco de Régua).
  const fill4 = (4 - (items.length % 4)) % 4;
  const fill2 = items.length % 2;
  return <div className="grid grid-cols-1 gap-px bg-regua sm:grid-cols-2 xl:grid-cols-4">
    {items.map((item) => <Tile key={item.id} item={item} pressed={state.indicador === item.id} onSelect={onSelect} />)}
    {Array.from({ length: fill4 }, (_, index) => <div key={`vazio-${index}`} aria-hidden
      className={cn("hidden bg-folha", index < fill2 ? "sm:block" : "xl:block")} />)}
  </div>;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="border-b border-regua last:border-b-0">
    <h3 className="m-0 border-b border-regua bg-folha-2 px-gutter py-1.5 text-[13px] font-semibold text-tinta-2">{title}</h3>
    {children}
  </section>;
}

export function Counts({ title, counts, order, onSituacao, active }: {
  title: string; counts: Record<string, number>; order: readonly string[]; onSituacao(s: string): void; active?: string;
}) {
  const present = order.filter((key) => (counts[key] ?? 0) > 0);
  return <div className="grid gap-1.5 px-gutter py-3">
    <h3 className="m-0 text-[13px] font-semibold">{title}</h3>
    {present.length === 0 ? <p className="m-0 text-[13px] text-muted-foreground">Nenhum documento.</p>
      : <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">{present.map((key) => <li key={key}>
          <button type="button" aria-pressed={active === key} onClick={() => onSituacao(key)}
            className={cn("inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-pill border border-input bg-folha px-3 text-[13px] pointer-coarse:min-h-11 hover:bg-mesa",
              active === key && "border-primary bg-selected forced-colors:border-[3px]")}>
            {situacaoLabel(key)} <span className="tabular font-semibold">{counts[key]}</span>
          </button>
        </li>)}</ul>}
  </div>;
}

function Formulas({ resumo, state }: { resumo: Resumo; state: RelState }) {
  return <details className="group border-t border-regua">
    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-gutter text-sm font-medium text-brand [&::-webkit-details-marker]:hidden">
      <ChevronRight size={16} aria-hidden className="shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
      Fórmula e abrangência
    </summary>
    <div className="grid gap-3 border-t border-regua px-gutter py-3 text-[13px]">
      <p className="m-0 max-w-[70ch]">
        Todo valor acima é <span className="font-semibold">calculado pela aplicação</span> somando os documentos do recorte (a Receita
        devolve valores por documento). Abrangência: matriz <span className="font-mono">{state.raiz}</span>, PA{" "}
        <span className="tabular">{formatPa(state.pa)}</span>, corte <span className="tabular">{formatInstant(resumo.contexto.corte)}</span>,{" "}
        {resumo.recorte === "RECORTE_FILTRADO" ? "recorte filtrado" : "período completo"}. Estágios não são somados entre si; crédito só é
        compensado com débito no saldo líquido do período (visão Saldo), mostrado à parte. Tolerância <span className="tabular">{resumo.contexto.regras.tolerancia}</span>; soma de itens do SAP por chave
        (regra N:1) não aprovada pelo Fiscal.
      </p>
      <dl className="m-0 grid gap-x-6 gap-y-2 sm:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
        {resumo.indicadores.map((item) => <div key={item.id} className="contents">
          <dt className="font-medium">{item.rotulo}</dt>
          <dd className="m-0 text-muted-foreground">
            {item.formula}. Campo <code className="font-mono text-[12px]">{item.campo}</code>.
            {item.ressalvas.map((code) => <span key={code} className="block text-warning">{RESSALVA_LABEL[code] ?? code}</span>)}
          </dd>
        </div>)}
      </dl>
    </div>
  </details>;
}

export function Indicators({ resumo, state, onSelect }: { resumo: Resumo; state: RelState; onSelect(id: string): void }) {
  const items = resumo.indicadores;
  let body;
  if (resumo.visao === "creditos") {
    body = GRUPO_CREDITO.map(([grupo, title]) => {
      const group = items.filter((item) => item.grupo === grupo);
      return group.length ? <Group key={grupo} title={title}><Grid items={group} state={state} onSelect={onSelect} /></Group> : null;
    });
  } else if (resumo.visao === "saldo") {
    body = <Grid items={items} state={state} onSelect={onSelect} />;
  } else if (resumo.visao === "conciliacao") {
    const entradas = items.filter((item) => item.operacao === "entrada");
    const saidas = items.filter((item) => item.operacao === "saida");
    body = <>
      {entradas.length > 0 && <Group title="Entradas (créditos, fornecedor)"><Grid items={entradas} state={state} onSelect={onSelect} /></Group>}
      {saidas.length > 0 && <Group title="Saídas (débitos, cliente)"><Grid items={saidas} state={state} onSelect={onSelect} /></Group>}
    </>;
  } else {
    body = <Grid items={items} state={state} onSelect={onSelect} />;
  }
  return <div>
    {body}
    <Formulas resumo={resumo} state={state} />
  </div>;
}

/** Quatro indicadores principais por visão (SPEC 05J); o restante fica em "Todos os indicadores". */
export const MAIN_KPIS: Record<RelState["visao"], readonly string[]> = {
  creditos: ["credito_apurado", "credito_apropriado", "credito_a_apropriar", "credito_saldo"],
  debitos: ["debito_apurado", "debito_extinto", "debito_suspenso", "debito_saldo"],
  saldo: ["debito_saldo", "credito_saldo"],
  conciliacao: ["entrada_delta", "apropriacao_delta", "saida_delta"],
};

export function KpiRow({ resumo, state, onSelect, onSituacao }: {
  resumo: Resumo; state: RelState; onSelect(id: string): void; onSituacao(situacao: string): void;
}) {
  const items = MAIN_KPIS[resumo.visao].map((id) => resumo.indicadores.find((item) => item.id === id)).filter((item): item is IndicadorResumo => Boolean(item));
  const cols = items.length >= 4 ? "xl:grid-cols-4" : items.length === 3 ? "xl:grid-cols-3" : "xl:grid-cols-2";
  return <div>
    {resumo.visao === "saldo" && <p className="m-0 border-b border-regua px-gutter py-2 text-[13px] text-tinta-2">Saldo devedor e saldo credor do recorte, separados; o saldo líquido do período vem abaixo, calculado à parte e nunca somado às parcelas.</p>}
    {items.length > 0 && <div className={cn("grid grid-cols-1 gap-px bg-regua sm:grid-cols-2", cols)}>
      {items.map((item) => <Tile key={item.id} item={item} pressed={state.indicador === item.id} onSelect={onSelect} />)}
      {items.length % 2 === 1 && <div aria-hidden className="hidden bg-folha sm:block xl:hidden" />}
    </div>}
    {resumo.visao === "saldo" && resumo.saldoLiquido && <SaldoLiquidoBlock item={resumo.saldoLiquido} />}
    {resumo.visao === "conciliacao" && <div className="grid border-t border-regua md:grid-cols-2 md:divide-x md:divide-regua">
      <Counts title="Situação da apuração" counts={resumo.contagens.apuracao} order={SITUACOES_APURACAO} onSituacao={onSituacao} active={state.situacao} />
      <Counts title="Situação da apropriação (entradas)" counts={resumo.contagens.apropriacao} order={SITUACOES_APROPRIACAO} onSituacao={onSituacao} active={state.situacao} />
    </div>}
  </div>;
}
