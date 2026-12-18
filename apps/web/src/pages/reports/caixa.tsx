import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, TriangleAlert } from "lucide-react";
import { EmptyState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/input";
import { PageGap, PageList, PageNumber, Pager, PageStep } from "@/components/ui/pagination";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatInstant } from "@/lib/coverage";
import { formatPa } from "@/lib/demo";
import { formatMoney } from "@/lib/money";
import { pageItems } from "@/lib/pagination";
import {
  AMBIENTE_REL_LABEL, BASE_CAIXA_LABEL, BASES_CAIXA, type BaseCaixa, buildRelSearch, CAIXA_SORT, CAIXA_SORT_LABEL, type CaixaFiltros,
  caixaFiltrosState, caixaOrdem, caixaSortState, COBERTURA_LABEL, type Escopos, type Perspectiva, PERSPECTIVA_LABEL, PERSPECTIVAS,
  pageState, perspectivaState, type RelState,
} from "@/lib/relatorios";
import {
  type Caixa, caixaPath, contraparteRotulo, contraparteTexto, fetchCaixa, type LinhaCaixa, perspectivaDe, tipoCurto, tipoTexto,
} from "@/lib/relatorios-caixa";
import { mergeScopeOptions } from "@/lib/url-state";
import { cn } from "@/lib/utils";
import { Segmented } from "./credit-sections";
import { Dinheiro, Estado, Notas, Par, Secao, useKeyed } from "./creditos";

/**
 * SPEC 05L · visão Caixa: composições de DARF vigentes de UMA perspectiva (pagamentos ou recolhimentos), lidas do
 * histórico tipado. Só apresentação: totais, "fecha", contraparte e vencimento no dia de Brasília vêm do servidor;
 * o total mostrado é sempre o INFORMADO. Pagamentos e recolhimentos nunca são somados entre si nem com o débito extinto.
 * Sem DARF a emitir: o número só identifica a linha paga.
 */

export const CAIXA_HEADING = "caixa-heading";
const PATH = "/relatorios";
const DARF = /^\d{17}$/;
const CHAVE = /^[A-Za-z0-9._:-]{1,100}$/;

/** Linha que não fecha: ícone + palavra (nunca só cor); o total continua o informado. */
export function NaoFechaBadge() {
  return <Badge tone="warning"><TriangleAlert size={12} aria-hidden />Não fecha
    <span className="sr-only">: principal + multa + juros diferente do total informado</span></Badge>;
}

function Darf({ linha, perspectiva, className }: { linha: LinhaCaixa; perspectiva: Perspectiva; className?: string }) {
  return <span className={cn("grid gap-0.5", className)}>
    <code data-ident className="font-mono text-[13px] break-all">{linha.numeroDarf}</code>
    <span className="text-xs text-muted-foreground"><abbr title={tipoTexto(perspectiva, linha.tipo)} className="no-underline">{tipoCurto(linha.tipo)}</abbr> · seq. <span className="tabular">{linha.sequencial}</span></span>
  </span>;
}

const dia = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** Último dia do mês do PA (valor inicial do "Até" ao trocar para uma base de data). */
function fimDoMes(pa: string): string {
  const [y, m] = pa.split("-").map(Number);
  return `${pa}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
}

function CaixaFiltrosForm({ state, escopos, escoposFailed, onApply }: {
  state: RelState; escopos?: Escopos; escoposFailed: boolean; onApply(filtros: CaixaFiltros): void;
}) {
  const [raiz, setRaiz] = useState(state.raiz);
  const [pa, setPa] = useState(state.pa);
  const [base, setBase] = useState<BaseCaixa>(state.base ?? "pa");
  const [de, setDe] = useState(state.de ?? `${state.pa}-01`);
  const [ate, setAte] = useState(state.ate ?? fimDoMes(state.pa));
  const [tipo, setTipo] = useState(state.tipo ?? "");
  const [darf, setDarf] = useState(state.darf ?? "");
  const [chave, setChave] = useState(state.chaveDfe ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const form = useRef<HTMLFormElement>(null);
  const perspectiva = perspectivaDe(state);
  const matrizes = mergeScopeOptions((escopos?.matrizes ?? []).map((item) => item.baseCnpj), [state.raiz]);
  const pas = mergeScopeOptions(escopos?.matrizes.find((item) => item.baseCnpj === raiz)?.pas ?? [], raiz === state.raiz ? [state.pa] : []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next: Record<string, string> = {};
    const numero = darf.replace(/\D/g, "");
    if (darf.trim() && !DARF.test(numero)) next.darf = "Use os 17 dígitos do DARF.";
    if (chave.trim() && !CHAVE.test(chave.trim())) next.chaveDfe = "Use letras, dígitos, ponto, dois-pontos, hífen ou sublinhado.";
    if (base !== "pa") {
      if (!de) next.de = "Informe a data inicial.";
      if (!ate) next.ate = "Informe a data final.";
      else if (de && ate < de) next.ate = "A data final deve ser igual ou posterior à inicial.";
      else if (de && ate >= addMonths(de, 12)) next.ate = "O intervalo tem no máximo 12 meses.";
    }
    setErrors(next);
    const invalid = ["de", "ate", "darf", "chaveDfe"].find((name) => next[name]);
    if (invalid) {
      window.requestAnimationFrame(() => form.current?.querySelector<HTMLInputElement>(`[name="${invalid}"]`)?.focus());
      return;
    }
    onApply({
      raiz, pa: pas.includes(pa) ? pa : (pas[0] ?? pa),
      ...(base === "pa" ? {} : { base, de, ate }),
      tipo: perspectiva === "pagamentos" && (tipo === "1" || tipo === "2") ? tipo : undefined,
      darf: numero || undefined, chaveDfe: chave.trim() || undefined,
    });
  };

  return <section aria-labelledby="caixa-filtros-heading" className="rounded-surface border border-regua bg-folha">
    <h2 id="caixa-filtros-heading" className="sr-only">Filtros da Caixa</h2>
    <form ref={form} noValidate onSubmit={submit} aria-labelledby="caixa-filtros-heading"
      className="grid grid-cols-1 items-end gap-3 px-gutter py-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-[repeat(4,minmax(0,1fr))_auto]">
      <Field label="Matriz (raiz do CNPJ)" hint={escoposFailed ? "Escopos indisponíveis; só a matriz atual está listada." : undefined}>
        {(props) => <Select {...props} name="raiz" value={raiz} className="font-mono" onChange={(event) => { setRaiz(event.target.value); setPa(""); }}>
          {matrizes.map((value) => <option key={value} value={value}>{value}</option>)}
        </Select>}
      </Field>
      <Field label="Base de data">
        {(props) => <Select {...props} name="base" value={base} onChange={(event) => setBase(event.target.value as BaseCaixa)}>
          {BASES_CAIXA.map((value) => <option key={value} value={value}>{BASE_CAIXA_LABEL[value]}</option>)}
        </Select>}
      </Field>
      {base === "pa"
        ? <Field label="Período (PA)">
            {(props) => <Select {...props} name="pa" value={pas.includes(pa) ? pa : (pas[0] ?? "")} className="tabular" onChange={(event) => setPa(event.target.value)}>
              {pas.map((value) => <option key={value} value={value}>{formatPa(value)}</option>)}
            </Select>}
          </Field>
        : <>
          <Field label="De" error={errors.de}>
            {(props) => <Input {...props} type="date" name="de" value={de} onChange={(event) => setDe(event.target.value)} />}
          </Field>
          <Field label="Até" error={errors.ate}>
            {(props) => <Input {...props} type="date" name="ate" value={ate} onChange={(event) => setAte(event.target.value)} />}
          </Field>
        </>}
      {perspectiva === "pagamentos" && <Field label="Tipo de DARF">
        {(props) => <Select {...props} name="tipo" value={tipo} onChange={(event) => setTipo(event.target.value)}>
          <option value="">RAD e PCONT</option><option value="1">RAD (pago pelo adquirente)</option><option value="2">PCONT (pago pelo contribuinte)</option>
        </Select>}
      </Field>}
      <Field label="Número do DARF" error={errors.darf}>
        {(props) => <Input {...props} name="darf" value={darf} inputMode="numeric" autoComplete="off" spellCheck={false} className="font-mono" placeholder="17 dígitos" onChange={(event) => setDarf(event.target.value)} />}
      </Field>
      <Field label="Chave do DF-e" error={errors.chaveDfe}>
        {(props) => <Input {...props} name="chaveDfe" value={chave} autoComplete="off" spellCheck={false} className="font-mono" placeholder="Trecho da chave" onChange={(event) => setChave(event.target.value)} />}
      </Field>
      <div className="flex flex-wrap items-center gap-2"><Button type="submit">Aplicar</Button></div>
      <p className="m-0 text-xs text-muted-foreground sm:col-span-2 lg:col-span-4 xl:col-span-5">
        Datas no fuso de Brasília, inclusivas; intervalo de até 12 meses. O vencimento de DARF RAD (data e hora) é contado no dia de Brasília.
      </p>
    </form>
  </section>;
}

/** Perspectiva: segmentado ≥768 px, `Select` abaixo. Cada troca é uma entrada de histórico (Voltar restaura). */
export function PerspectivaPicker({ state, onGo }: { state: RelState; onGo(next: RelState): void }) {
  const atual = perspectivaDe(state);
  return <>
    <label className="grid gap-1 text-[13px] font-medium md:hidden">Perspectiva
      <Select value={atual} onChange={(event) => onGo(perspectivaState(state, event.target.value as Perspectiva))}>
        {PERSPECTIVAS.map((p) => <option key={p} value={p}>{PERSPECTIVA_LABEL[p]}</option>)}
      </Select>
    </label>
    <Segmented label="Perspectiva do caixa" className="hidden md:block" items={PERSPECTIVAS.map((p) => {
      const next = perspectivaState(state, p);
      return { key: p, href: `${PATH}${buildRelSearch(next)}`, current: atual === p, onGo: () => onGo(next), text: PERSPECTIVA_LABEL[p] };
    })} />
  </>;
}

function SortHead({ state, campo, label, onSort, numeric = true, className }: {
  state: RelState; campo: string; label: string; onSort(campo: string): void; numeric?: boolean; className?: string;
}) {
  const ordem = caixaOrdem(state);
  const ativo = ordem.campo === campo;
  const Icon = !ativo ? ArrowUpDown : ordem.direcao === "desc" ? ArrowDown : ArrowUp;
  return <TableHead scope="col" aria-sort={ativo ? (ordem.direcao === "desc" ? "descending" : "ascending") : "none"}
    className={cn("h-10 bg-folha-2 px-2 whitespace-normal", numeric && "text-right", className)}>
    <button type="button" onClick={() => onSort(campo)}
      className={cn("-mx-1 inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-chip px-1 text-[13px] leading-4 font-medium hover:bg-tinta/[.06] pointer-coarse:min-h-11",
        numeric && "flex-row-reverse", ativo ? "text-foreground" : "text-muted-foreground")}>
      {label}<Icon size={14} aria-hidden className={cn("shrink-0", !ativo && "opacity-60")} />
    </button>
  </TableHead>;
}

function Head({ children, className }: { children: ReactNode; className?: string }) {
  return <TableHead scope="col" className={cn("h-10 bg-folha-2 px-2 text-[13px] font-medium whitespace-normal text-muted-foreground", className)}>{children}</TableHead>;
}

const STICKY = "sticky left-0 z-[1] border-r border-regua";
const CELL = "h-11 border-b border-regua px-2 py-1.5";
const FOOT = "border-t border-regua-forte bg-folha-2 px-2 py-2";

function Total({ linha }: { linha: LinhaCaixa }) {
  return <span className="inline-grid justify-items-end gap-1"><span className="whitespace-nowrap">{formatMoney(linha.total)}</span>{!linha.fecha && <NaoFechaBadge />}</span>;
}

function CaixaTabela({ dados, state, onSort }: { dados: Caixa; state: RelState; onSort(campo: string): void }) {
  const perspectiva = perspectivaDe(state);
  return <div role="region" aria-labelledby={CAIXA_HEADING} tabIndex={0} className="relative overflow-auto border-t border-regua"
    style={{ maxHeight: "max(20rem, calc(100dvh - 3.5rem - var(--contextbar-h, 0px) - 7rem))" }}>
    <Table className="border-separate border-spacing-0 text-sm">
      <caption className="sr-only">{PERSPECTIVA_LABEL[perspectiva]}, página {dados.pagina} de {dados.totalPaginas}, {dados.total} linhas</caption>
      <TableHeader className="sticky top-0 z-20">
        <TableRow className="hover:bg-transparent">
          <SortHead state={state} campo="numeroDarf" label="DARF" onSort={onSort} numeric={false} className={cn("w-[10.5rem] min-w-[10.5rem] pl-gutter", STICKY)} />
          <SortHead state={state} campo="pa" label="PA" onSort={onSort} numeric={false} className="w-[5rem] min-w-[5rem]" />
          <SortHead state={state} campo="arrecadacao" label="Arrecadação" onSort={onSort} numeric={false} className="w-[6.5rem] min-w-[6.5rem]" />
          <SortHead state={state} campo="vencimento" label="Vencimento" onSort={onSort} numeric={false} className="w-[6.5rem] min-w-[6.5rem]" />
          <Head className="w-[9.5rem] min-w-[9.5rem]">{contraparteRotulo(perspectiva)}</Head>
          <Head className="w-[9rem] min-w-[9rem]">Chave do DF-e</Head>
          <SortHead state={state} campo="principal" label="Principal" onSort={onSort} className="w-[7rem] min-w-[7rem]" />
          <Head className="w-[5.5rem] min-w-[5.5rem] text-right">Multa</Head>
          <Head className="w-[5.5rem] min-w-[5.5rem] text-right">Juros</Head>
          <SortHead state={state} campo="total" label="Total informado" onSort={onSort} className="w-[8rem] min-w-[8rem] pr-gutter" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {dados.linhas.map((linha) => <TableRow key={`${linha.numeroDarf}-${linha.sequencial}-${linha.pa}`} className="group hover:bg-mesa">
          <TableHead scope="row" className={cn("h-11 w-[10.5rem] border-b border-regua bg-folha py-1.5 pr-2 pl-gutter text-left font-normal text-foreground group-hover:bg-mesa", STICKY)}>
            <Darf linha={linha} perspectiva={perspectiva} />
          </TableHead>
          <TableCell className={cn(CELL, "tabular")}>{formatPa(linha.pa)}</TableCell>
          <TableCell className={cn(CELL, "tabular")}>{dia(linha.dataArrecadacao)}</TableCell>
          <TableCell className={cn(CELL, "tabular")}>{dia(linha.vencimento)}</TableCell>
          <TableCell className={cn(CELL, "text-[13px]")}>{linha.contraparte ? <code className="font-mono whitespace-nowrap">{contraparteTexto(perspectiva, linha)}</code> : <span className="text-muted-foreground">{contraparteTexto(perspectiva, linha)}</span>}</TableCell>
          <TableCell className={cn(CELL, "text-xs whitespace-normal")}>{linha.chaveDfe ? <code className="font-mono break-all">{linha.chaveDfe}</code> : <span className="text-muted-foreground">Sem chave</span>}</TableCell>
          <TableCell className={cn(CELL, "text-right tabular")}>{formatMoney(linha.principal)}</TableCell>
          <TableCell className={cn(CELL, "text-right tabular")}>{formatMoney(linha.multa)}</TableCell>
          <TableCell className={cn(CELL, "text-right tabular")}>{formatMoney(linha.juros)}</TableCell>
          <TableCell className={cn(CELL, "pr-gutter text-right tabular")}><Total linha={linha} /></TableCell>
        </TableRow>)}
      </TableBody>
      <TableFooter className="sticky bottom-0 z-20 border-t-0">
        <TableRow className="hover:bg-transparent">
          <TableHead scope="row" className={cn(FOOT, "pl-gutter text-left text-[13px] font-semibold whitespace-normal text-foreground", STICKY)}>Total (todas as páginas)</TableHead>
          <TableCell colSpan={5} className={cn(FOOT, "text-xs text-muted-foreground")}><span className="tabular">{dados.total}</span> {dados.total === 1 ? "linha" : "linhas"}</TableCell>
          <TableCell className={cn(FOOT, "text-right tabular font-semibold")}><Dinheiro valor={dados.totais?.principal ?? null} /></TableCell>
          <TableCell className={cn(FOOT, "text-right tabular font-semibold")}><Dinheiro valor={dados.totais?.multa ?? null} /></TableCell>
          <TableCell className={cn(FOOT, "text-right tabular font-semibold")}><Dinheiro valor={dados.totais?.juros ?? null} /></TableCell>
          <TableCell className={cn(FOOT, "pr-gutter text-right tabular font-semibold")}><Dinheiro valor={dados.totais?.total ?? null} /></TableCell>
        </TableRow>
      </TableFooter>
    </Table>
  </div>;
}

function CaixaCartoes({ dados, state }: { dados: Caixa; state: RelState }) {
  const perspectiva = perspectivaDe(state);
  return <>
    <ul aria-label={`Linhas de ${PERSPECTIVA_LABEL[perspectiva].toLowerCase()}`} className="m-0 grid list-none gap-px border-t border-regua bg-regua p-0 md:grid-cols-2">
      {dados.linhas.map((linha) => <li key={`${linha.numeroDarf}-${linha.sequencial}-${linha.pa}`} className="grid content-start gap-2 bg-folha px-gutter py-3">
        <div className="flex flex-wrap items-start justify-between gap-2"><Darf linha={linha} perspectiva={perspectiva} />{!linha.fecha && <NaoFechaBadge />}</div>
        <dl className="m-0 grid gap-1 text-[13px]">
          <Par rotulo="PA">{formatPa(linha.pa)}</Par>
          <Par rotulo="Arrecadação">{dia(linha.dataArrecadacao)}</Par>
          <Par rotulo="Vencimento">{dia(linha.vencimento)}</Par>
          <Par rotulo={contraparteRotulo(perspectiva)}>{linha.contraparte ? <code className="font-mono">{contraparteTexto(perspectiva, linha)}</code> : contraparteTexto(perspectiva, linha)}</Par>
          <Par rotulo="Principal">{formatMoney(linha.principal)}</Par>
          <Par rotulo="Multa">{formatMoney(linha.multa)}</Par>
          <Par rotulo="Juros">{formatMoney(linha.juros)}</Par>
          <Par rotulo="Total informado"><span className="font-semibold">{formatMoney(linha.total)}</span></Par>
        </dl>
        {linha.chaveDfe && <p className="m-0 text-xs text-muted-foreground">Chave do DF-e <code className="block font-mono break-all text-foreground">{linha.chaveDfe}</code></p>}
      </li>)}
      {dados.linhas.length % 2 === 1 && <li aria-hidden className="hidden bg-folha md:block" />}
    </ul>
    <section aria-label="Total de todas as páginas" className="border-t border-regua bg-folha-2 px-gutter py-3">
      <h3 className="m-0 mb-1 text-[13px] font-semibold">Total <span className="font-normal text-muted-foreground">(todas as páginas, {dados.total} {dados.total === 1 ? "linha" : "linhas"})</span></h3>
      <dl className="m-0 grid gap-1 text-[13px] sm:grid-cols-2 sm:gap-x-6">
        <Par rotulo="Principal"><Dinheiro valor={dados.totais?.principal ?? null} /></Par>
        <Par rotulo="Multa"><Dinheiro valor={dados.totais?.multa ?? null} /></Par>
        <Par rotulo="Juros"><Dinheiro valor={dados.totais?.juros ?? null} /></Par>
        <Par rotulo="Total informado"><Dinheiro valor={dados.totais?.total ?? null} /></Par>
      </dl>
    </section>
  </>;
}

function Contexto({ dados }: { dados: Caixa }) {
  const ctx = dados.contexto;
  const intervalo = ctx.base === "pa" ? (ctx.de === ctx.ate ? formatPa(ctx.de) : `${formatPa(ctx.de)} a ${formatPa(ctx.ate)}`) : `${dia(ctx.de)} a ${dia(ctx.ate)}`;
  return <dl className="m-0 flex flex-wrap gap-x-5 gap-y-1 border-t border-regua px-gutter py-2 text-[13px]">
    <div className="flex gap-1"><dt className="text-muted-foreground">Ambiente</dt><dd className="m-0">{AMBIENTE_REL_LABEL[ctx.environment]}</dd></div>
    <div className="flex gap-1"><dt className="text-muted-foreground">Matriz</dt><dd className="m-0 font-mono">{ctx.baseCnpj}</dd></div>
    <div className="flex gap-1"><dt className="text-muted-foreground">{BASE_CAIXA_LABEL[ctx.base]}</dt><dd className="m-0 tabular">{intervalo}</dd></div>
    <div className="flex gap-1"><dt className="text-muted-foreground">Corte</dt><dd className="m-0 tabular">{formatInstant(ctx.corte)}</dd></div>
    <div className="flex gap-1"><dt className="text-muted-foreground">Cobertura</dt><dd className="m-0">{ctx.cobertura ? COBERTURA_LABEL[ctx.cobertura.situacao] : "Sem declaração"}</dd></div>
    <div className="flex gap-1"><dt className="text-muted-foreground">Procedência</dt><dd className="m-0">{ctx.procedencia.rotulo}</dd></div>
    <div className="flex gap-1"><dt className="text-muted-foreground">Aprovação fiscal</dt><dd className="m-0">Não aprovada</dd></div>
  </dl>;
}

export function CaixaSection({ state, escopos, escoposFailed, onGo }: {
  state: RelState; escopos?: Escopos; escoposFailed: boolean; onGo(next: RelState, focus?: string): void;
}) {
  const recurso = useKeyed(caixaPath(state), (signal) => fetchCaixa(state, signal));
  const { data, error } = recurso;
  const perspectiva = perspectivaDe(state);
  const ordem = caixaOrdem(state);
  const ordenar = (campo: string, direcao?: "asc" | "desc") => onGo(caixaSortState(state, campo, direcao));
  const pagina = (n: number) => onGo(pageState(state, n), CAIXA_HEADING);

  let body: ReactNode;
  if (error) body = <Estado error={error} title={`Não foi possível carregar ${PERSPECTIVA_LABEL[perspectiva].toLowerCase()}`} onRetry={recurso.retry} />;
  else if (!data) body = <LoadingState label={`Carregando ${PERSPECTIVA_LABEL[perspectiva].toLowerCase()}`} lines={5} className="border-t border-regua p-gutter" />;
  else body = <>
    <Contexto dados={data} />
    {(data.contexto.historico.lotesOficiais === 0 || data.linhasQueNaoFecham > 0 || data.conflitos > 0 || data.contexto.cobertura?.situacao !== "COMPLETA") &&
      <div className="grid gap-2 border-t border-regua px-gutter py-2.5">
        {data.contexto.historico.lotesOficiais === 0 && <Alert tone="info">Sem lote de {PERSPECTIVA_LABEL[perspectiva].toLowerCase()} da Receita gravado nesta matriz e ambiente. Consulte o feed em Sincronizações ou Receita Federal.</Alert>}
        {data.linhasQueNaoFecham > 0 && <Alert tone="warning"><span className="tabular">{data.linhasQueNaoFecham}</span> {data.linhasQueNaoFecham === 1 ? "linha não fecha" : "linhas não fecham"} (principal + multa + juros diferente do total). O total exibido e somado é o informado pela Receita.</Alert>}
        {data.conflitos > 0 && <Alert tone="warning"><span className="tabular">{data.conflitos}</span> {data.conflitos === 1 ? "linha está" : "linhas estão"} em conflito de versão (arquivos com a mesma data de geração e valores diferentes) e {data.conflitos === 1 ? "fica" : "ficam"} fora da lista e dos totais.</Alert>}
        {data.contexto.historico.lotesOficiais > 0 && data.contexto.cobertura?.situacao !== "COMPLETA" && <Alert tone="warning">Cobertura do feed não declarada completa: a lista usa só os arquivos já gravados e pode mudar.</Alert>}
      </div>}
    {data.total === 0
      ? <EmptyState embedded title={`Nenhuma linha de ${PERSPECTIVA_LABEL[perspectiva].toLowerCase()} neste recorte`}>Nenhum total é exibido; ausência não vira zero.</EmptyState>
      : <>
        <div className="flex flex-wrap items-end gap-2 border-t border-regua px-gutter py-2.5 xl:hidden">
          <label className="grid gap-1 text-[13px] font-medium">Ordenar por
            <Select value={ordem.campo} className="w-auto min-w-44" onChange={(event) => ordenar(event.target.value, ordem.direcao)}>
              {CAIXA_SORT.map((campo) => <option key={campo} value={campo}>{CAIXA_SORT_LABEL[campo]}</option>)}
            </Select>
          </label>
          <label className="grid gap-1 text-[13px] font-medium">Direção
            <Select value={ordem.direcao} className="w-auto min-w-36" onChange={(event) => ordenar(ordem.campo, event.target.value === "asc" ? "asc" : "desc")}>
              <option value="desc">Decrescente</option><option value="asc">Crescente</option>
            </Select>
          </label>
        </div>
        <div className="hidden xl:block"><CaixaTabela dados={data} state={state} onSort={(campo) => ordenar(campo)} /></div>
        <div className="xl:hidden"><CaixaCartoes dados={data} state={state} /></div>
        <Pager label={`Paginação de ${PERSPECTIVA_LABEL[perspectiva].toLowerCase()}`}>
          <p className="m-0 mr-auto tabular" role="status">Página {data.pagina} de {data.totalPaginas} · {data.total} {data.total === 1 ? "linha" : "linhas"}</p>
          <PageStep dir="prev" disabled={recurso.loading || data.pagina <= 1} onClick={() => pagina(data.pagina - 1)} />
          <PageList>{pageItems(data.pagina, data.totalPaginas).map((entry, index) => entry === "gap"
            ? <PageGap key={`gap-${index}`} />
            : <PageNumber key={entry} page={entry} current={entry === data.pagina} onClick={() => entry !== data.pagina && pagina(entry)} />)}</PageList>
          <PageStep dir="next" disabled={recurso.loading || data.pagina >= data.totalPaginas} onClick={() => pagina(data.pagina + 1)} />
        </Pager>
      </>}
    <Notas itens={[
      perspectiva === "pagamentos"
        ? "Pagamentos: DARF que extinguem débitos da empresa (RAD pago pelo adquirente e PCONT pago pela própria empresa), por composição (DARF, sequencial e PA)."
        : "Recolhimentos: DARF RAD em que a empresa, como adquirente, recolheu a CBS do fornecedor, por composição (DARF, sequencial e PA).",
      "Pagamentos e recolhimentos nunca são somados entre si nem com o débito extinto. Os valores são os informados pela Receita; a linha que não fecha não é corrigida.",
      "Vale a versão mais recente de cada composição (maior data de geração do arquivo); arquivo atrasado não substitui o mais novo. Lido do histórico tipado, no corte indicado.",
      "Sem emissão de DARF: o número só identifica a guia já paga. Evidência de software; regra do Fiscal revisável, não aprovada.",
    ]} />
  </>;

  return <>
    <PerspectivaPicker state={state} onGo={(next) => onGo(next)} />
    <CaixaFiltrosForm key={`${state.raiz}|${state.pa}|${perspectiva}|${state.base ?? ""}|${state.de ?? ""}|${state.ate ?? ""}|${state.tipo ?? ""}|${state.darf ?? ""}|${state.chaveDfe ?? ""}`}
      state={state} escopos={escopos} escoposFailed={escoposFailed} onApply={(filtros) => onGo(caixaFiltrosState(state, filtros), CAIXA_HEADING)} />
    <Secao id={CAIXA_HEADING} busy={recurso.loading}
      title={<>{PERSPECTIVA_LABEL[perspectiva]} {data && <span className="text-sm font-normal text-muted-foreground">· <span className="tabular">{data.total}</span> {data.total === 1 ? "linha" : "linhas"}</span>}</>}
      description={perspectiva === "pagamentos" ? "Composições de DARF pagas que extinguem débitos da empresa, lidas da Receita." : "Composições de DARF recolhidas pela empresa como adquirente, lidas da Receita."}>
      {body}
    </Secao>
  </>;
}
