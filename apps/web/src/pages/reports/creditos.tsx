import type { ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, TriangleAlert } from "lucide-react";
import { EmptyState, ErrorState, LoadingState, RestrictedState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge } from "@/components/ui/card";
import { Select } from "@/components/ui/input";
import { PageGap, PageList, PageNumber, Pager, PageStep } from "@/components/ui/pagination";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiError } from "@/lib/api";
import { formatInstant } from "@/lib/coverage";
import { formatPa } from "@/lib/demo";
import { pageItems } from "@/lib/pagination";
import {
  type BaseIdade, COBERTURA_LABEL, type Contexto, erroRelatorio, type EvolucaoLinha, evolucaoPath, faixaDocsState, faixaTexto,
  fetchEvolucao, fetchFornecedores, fetchIdade, fornecedoresPath, GRUPO_SORT, GRUPO_SORT_LABEL, type GrupoFornecedor, grupoDocsState,
  grupoTexto, IDENTIFICACAO_TEXTO, idadePath, NAO_IDENTIFICADO, pageState, parceiroMotivoLabel, percentualTexto, type RelState, sortState, valueText,
} from "@/lib/relatorios";
import { useResource } from "@/lib/use-resource";
import { cn } from "@/lib/utils";

/**
 * SPEC 05K: seções agregadas da visão Créditos. Só apresentação: grupos, faixas, percentuais e totais vêm calculados do
 * servidor (Decimal, 2 casas, HALF_UP); ausente = "Não informado", nunca zero. Clicar num grupo ou faixa abre a lista
 * filtrada (nova entrada de histórico). Sem gráfico e sem movimento.
 */

export function useKeyed<T>(key: string, load: (signal: AbortSignal) => Promise<T>) {
  const resource = useResource(async (signal) => ({ key, value: await load(signal) }), [key]);
  const fresh = resource.data?.key === key ? resource.data.value : undefined;
  return { data: fresh, error: resource.error, loading: resource.loading || (fresh === undefined && !resource.error), retry: resource.retry };
}

const ORIGEM_LABEL: Record<string, string> = { RECOLHIMENTO: "Recolhimento", SAP: "SAP", DERIVADO_DA_CHAVE: "Chave de acesso" };
const origensTexto = (origens: string[]) => origens.length ? origens.map((o) => ORIGEM_LABEL[o] ?? o).join(", ") : "Sem fonte";

/** Fontes em desacordo num grupo: ícone + palavra (nunca só cor). */
export function DivergenteBadge({ quantidade }: { quantidade: number }) {
  if (quantidade <= 0) return null;
  return <Badge tone="warning"><TriangleAlert size={12} aria-hidden />Fontes divergentes
    <span className="sr-only"> em {quantidade} {quantidade === 1 ? "documento" : "documentos"}</span></Badge>;
}

export function Estado({ error, title, onRetry }: { error: ApiError; title: string; onRetry(): void }) {
  if (error.status === 403) return <div className="p-gutter"><RestrictedState title="Ambiente restrito">Seu perfil não pode ler este ambiente. O servidor também recusa a leitura.</RestrictedState></div>;
  if (error.status === 404) return <EmptyState embedded title="Sem dados para esta matriz e PA">Nenhum total é exibido.</EmptyState>;
  return <ErrorState embedded {...erroRelatorio(error, title)} onRetry={onRetry} />;
}

export function Secao({ id, title, description, children, busy }: { id: string; title: ReactNode; description: ReactNode; children: ReactNode; busy?: boolean }) {
  return <section aria-labelledby={id} aria-busy={busy || undefined} className="min-w-0 rounded-surface border border-regua bg-folha">
    <header className="grid gap-0.5 px-gutter py-2.5">
      <h2 id={id} tabIndex={-1} className="m-0 text-base font-semibold tracking-[-0.01em] outline-none">{title}</h2>
      <p className="m-0 max-w-[100ch] text-[13px] text-muted-foreground">{description}</p>
    </header>
    {children}
  </section>;
}

export function Notas({ itens }: { itens: ReactNode[] }) {
  return <ul className="m-0 grid list-disc gap-1 border-t border-regua py-3 pr-gutter pl-[calc(var(--gutter)+1rem)] text-[13px] text-muted-foreground">
    {itens.map((item, index) => <li key={index}>{item}</li>)}
  </ul>;
}

const coberturaIncompleta = (contexto: Contexto) => contexto.cobertura.receita.entrada.situacao !== "COMPLETA";

// ---- Por fornecedor ----

export const FORNECEDORES_HEADING = "fornecedores-heading";

function Grupo({ grupo, className }: { grupo: string; className?: string }) {
  return grupo === NAO_IDENTIFICADO
    ? <span className={cn("font-medium", className)}>Não identificado</span>
    : <code data-ident className={cn("font-mono text-[13px] whitespace-nowrap", className)}>{grupoTexto(grupo)}</code>;
}

function MotivosNaoIdentificado({ grupo }: { grupo: GrupoFornecedor }) {
  const motivos = Object.entries(grupo.motivos);
  if (!motivos.length) return null;
  return <ul className="m-0 grid list-none gap-0.5 p-0 text-xs text-muted-foreground">
    {motivos.map(([motivo, n]) => <li key={motivo}><span className="tabular">{n}</span> · {parceiroMotivoLabel(motivo)}</li>)}
  </ul>;
}

function VerDocumentos({ grupo, onGo }: { grupo: string; onGo(): void }) {
  return <Button variant="outline" size="sm" onClick={onGo}>
    Ver documentos<span className="sr-only"> do fornecedor {grupoTexto(grupo)}</span>
  </Button>;
}

const SORT_ICON = (state: RelState, campo: string) =>
  state.ordenar !== campo ? ArrowUpDown : state.direcao === "desc" ? ArrowDown : ArrowUp;
// Sem `ordenar` na URL, o servidor ordena por a apropriar decrescente (desempate CNPJ).
const ordemAtual = (state: RelState) => ({ campo: state.ordenar ?? "a_apropriar", direcao: state.ordenar ? state.direcao ?? "asc" : "desc" });

function GrupoHead({ state, campo, label, onSort, numeric = true, className }: {
  state: RelState; campo: string; label: string; onSort(campo: string): void; numeric?: boolean; className?: string;
}) {
  const ordem = ordemAtual(state);
  const ativo = ordem.campo === campo;
  const Icon = ativo ? (ordem.direcao === "desc" ? ArrowDown : ArrowUp) : SORT_ICON(state, campo);
  return <TableHead scope="col" aria-sort={ativo ? (ordem.direcao === "desc" ? "descending" : "ascending") : "none"}
    className={cn("h-10 bg-folha-2 px-2 whitespace-normal", numeric && "text-right", className)}>
    <button type="button" onClick={() => onSort(campo)}
      className={cn("inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-chip px-1 -mx-1 text-[13px] leading-4 font-medium hover:bg-tinta/[.06] pointer-coarse:min-h-11",
        numeric && "flex-row-reverse", ativo ? "text-foreground" : "text-muted-foreground")}>
      {label}<Icon size={14} aria-hidden className={cn("shrink-0", !ativo && "opacity-60")} />
    </button>
  </TableHead>;
}

export function Dinheiro({ valor }: { valor: string | null }) {
  return <span className={cn("whitespace-nowrap", valor === null && "text-muted-foreground")}>{valueText(valor)}</span>;
}

function Pendencia({ grupo }: { grupo: Pick<GrupoFornecedor, "aApropriar" | "participacaoPendencias"> }) {
  return <span className="inline-grid justify-items-end"><Dinheiro valor={grupo.aApropriar} />
    <span className="text-xs whitespace-nowrap text-muted-foreground">{grupo.participacaoPendencias === null ? "participação não informada" : `${percentualTexto(grupo.participacaoPendencias)} das pendências`}</span></span>;
}

const STICKY = "sticky left-0 z-[1] border-r border-regua";

function FornecedoresTabela({ dados, state, onSort, onGrupo }: {
  dados: NonNullable<ReturnType<typeof useFornecedores>["data"]>; state: RelState; onSort(campo: string): void; onGrupo(grupo: string): void;
}) {
  return <div role="region" aria-labelledby={FORNECEDORES_HEADING} tabIndex={0} className="relative overflow-auto border-t border-regua"
    style={{ maxHeight: "max(20rem, calc(100dvh - 3.5rem - var(--contextbar-h, 0px) - 7rem))" }}>
    <Table className="border-separate border-spacing-0 text-sm">
      <caption className="sr-only">Créditos por fornecedor, página {dados.pagina} de {dados.totalPaginas}, {dados.total} grupos</caption>
      <TableHeader className="sticky top-0 z-20">
        <TableRow className="hover:bg-transparent">
          <GrupoHead state={state} campo="cnpj" label="Fornecedor (CNPJ)" onSort={onSort} numeric={false} className={cn("w-[12.5rem] max-w-[12.5rem] min-w-[12.5rem] pl-gutter", STICKY)} />
          <TableHead scope="col" className="h-10 w-[8.5rem] min-w-[8.5rem] bg-folha-2 px-2 text-[13px] font-medium text-muted-foreground">Origem</TableHead>
          <GrupoHead state={state} campo="documentos" label="Documentos" onSort={onSort} className="w-[6.5rem] min-w-[6.5rem]" />
          <GrupoHead state={state} campo="apurado" label="Apurado" onSort={onSort} className="w-[7rem] min-w-[7rem]" />
          <GrupoHead state={state} campo="apropriado" label="Apropriado" onSort={onSort} className="w-[7rem] min-w-[7rem]" />
          <GrupoHead state={state} campo="percentual" label="% apropriação" onSort={onSort} className="w-[7rem] min-w-[7rem]" />
          <GrupoHead state={state} campo="a_apropriar" label="A apropriar" onSort={onSort} className="w-[9.5rem] min-w-[9.5rem]" />
          <GrupoHead state={state} campo="saldo_credor" label="Saldo credor" onSort={onSort} className="w-[7rem] min-w-[7rem]" />
          <TableHead scope="col" className="h-10 w-[9rem] min-w-[9rem] bg-folha-2 pr-gutter text-right"><span className="sr-only">Ações</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {dados.grupos.map((grupo) => <TableRow key={grupo.grupo} className="group hover:bg-mesa">
          <TableHead scope="row" className={cn("h-11 w-[12.5rem] max-w-[12.5rem] border-b border-regua bg-folha py-1.5 pr-2 pl-gutter text-left font-normal whitespace-normal text-foreground group-hover:bg-mesa", STICKY)}>
            <span className="grid gap-0.5"><Grupo grupo={grupo.grupo} /><MotivosNaoIdentificado grupo={grupo} /></span>
          </TableHead>
          <TableCell className="h-11 border-b border-regua px-2 py-1.5 text-[13px] whitespace-normal">
            <span className="grid justify-items-start gap-1">{origensTexto(grupo.origens)}<DivergenteBadge quantidade={grupo.divergentes} /></span>
          </TableCell>
          <TableCell className="h-11 border-b border-regua px-2 py-1.5 text-right tabular">{grupo.documentos}</TableCell>
          <TableCell className="h-11 border-b border-regua px-2 py-1.5 text-right tabular"><Dinheiro valor={grupo.apurado} /></TableCell>
          <TableCell className="h-11 border-b border-regua px-2 py-1.5 text-right tabular"><Dinheiro valor={grupo.apropriado} /></TableCell>
          <TableCell className="h-11 border-b border-regua px-2 py-1.5 text-right tabular">{percentualTexto(grupo.percentualApropriacao)}</TableCell>
          <TableCell className="h-11 border-b border-regua px-2 py-1.5 text-right tabular"><Pendencia grupo={grupo} /></TableCell>
          <TableCell className="h-11 border-b border-regua px-2 py-1.5 text-right tabular"><Dinheiro valor={grupo.saldoCredor} /></TableCell>
          <TableCell className="h-11 border-b border-regua py-1.5 pr-gutter text-right"><VerDocumentos grupo={grupo.grupo} onGo={() => onGrupo(grupo.grupo)} /></TableCell>
        </TableRow>)}
      </TableBody>
      <TableFooter className="sticky bottom-0 z-20 border-t-0">
        <TableRow className="hover:bg-transparent">
          <TableHead scope="row" className={cn("border-t border-regua-forte bg-folha-2 py-2 pr-2 pl-gutter text-left text-[13px] font-semibold whitespace-normal text-foreground", STICKY)}>Total (todas as páginas)</TableHead>
          <TableCell className="border-t border-regua-forte bg-folha-2 px-2 py-2 text-xs text-muted-foreground"><span className="tabular">{dados.total}</span> {dados.total === 1 ? "grupo" : "grupos"}</TableCell>
          <TableCell className="border-t border-regua-forte bg-folha-2 px-2 py-2 text-right tabular font-semibold">{dados.totais.documentos}</TableCell>
          <TableCell className="border-t border-regua-forte bg-folha-2 px-2 py-2 text-right tabular font-semibold"><Dinheiro valor={dados.totais.apurado} /></TableCell>
          <TableCell className="border-t border-regua-forte bg-folha-2 px-2 py-2 text-right tabular font-semibold"><Dinheiro valor={dados.totais.apropriado} /></TableCell>
          <TableCell className="border-t border-regua-forte bg-folha-2 px-2 py-2 text-right tabular font-semibold">{percentualTexto(dados.totais.percentualApropriacao)}</TableCell>
          <TableCell className="border-t border-regua-forte bg-folha-2 px-2 py-2 text-right tabular font-semibold"><Dinheiro valor={dados.totais.aApropriar} /></TableCell>
          <TableCell className="border-t border-regua-forte bg-folha-2 px-2 py-2 text-right tabular font-semibold"><Dinheiro valor={dados.totais.saldoCredor} /></TableCell>
          <TableCell className="border-t border-regua-forte bg-folha-2 pr-gutter" />
        </TableRow>
      </TableFooter>
    </Table>
  </div>;
}

export function Par({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">{rotulo}</dt><dd className="m-0 text-right tabular">{children}</dd></div>;
}

function FornecedoresCartoes({ dados, onGrupo }: { dados: NonNullable<ReturnType<typeof useFornecedores>["data"]>; onGrupo(grupo: string): void }) {
  return <>
    <ul aria-label="Créditos por fornecedor" className="m-0 grid list-none gap-px border-t border-regua bg-regua p-0 md:grid-cols-2">
      {dados.grupos.map((grupo) => <li key={grupo.grupo} className="grid content-start gap-2 bg-folha px-gutter py-3">
        <div className="flex flex-wrap items-center gap-2"><Grupo grupo={grupo.grupo} className="text-sm" /><DivergenteBadge quantidade={grupo.divergentes} /></div>
        <p className="m-0 text-[13px] text-muted-foreground">Origem: {origensTexto(grupo.origens)}</p>
        <MotivosNaoIdentificado grupo={grupo} />
        <dl className="m-0 grid gap-1 text-[13px]">
          <Par rotulo="A apropriar"><Pendencia grupo={grupo} /></Par>
          <Par rotulo="Saldo credor"><Dinheiro valor={grupo.saldoCredor} /></Par>
          <Par rotulo="% de apropriação">{percentualTexto(grupo.percentualApropriacao)}</Par>
          <Par rotulo="Documentos">{grupo.documentos}</Par>
        </dl>
        <div><VerDocumentos grupo={grupo.grupo} onGo={() => onGrupo(grupo.grupo)} /></div>
      </li>)}
      {dados.grupos.length % 2 === 1 && <li aria-hidden className="hidden bg-folha md:block" />}
    </ul>
    <section aria-label="Total de todas as páginas" className="border-t border-regua bg-folha-2 px-gutter py-3">
      <h3 className="m-0 mb-1 text-[13px] font-semibold">Total <span className="font-normal text-muted-foreground">(todas as páginas, {dados.total} {dados.total === 1 ? "grupo" : "grupos"})</span></h3>
      <dl className="m-0 grid gap-1 text-[13px] sm:grid-cols-2 sm:gap-x-6">
        <Par rotulo="A apropriar"><Dinheiro valor={dados.totais.aApropriar} /></Par>
        <Par rotulo="Saldo credor"><Dinheiro valor={dados.totais.saldoCredor} /></Par>
        <Par rotulo="% de apropriação">{percentualTexto(dados.totais.percentualApropriacao)}</Par>
        <Par rotulo="Documentos">{dados.totais.documentos}</Par>
      </dl>
    </section>
  </>;
}

const useFornecedores = (state: RelState) => useKeyed(fornecedoresPath(state), (signal) => fetchFornecedores(state, signal));

export function FornecedoresSection({ state, onGo }: { state: RelState; onGo(next: RelState, focus?: string): void }) {
  const recurso = useFornecedores(state);
  const { data, error } = recurso;
  const ordem = ordemAtual(state);
  const ordenar = (campo: string, direcao?: "asc" | "desc") => onGo(sortState(state, campo,
    direcao ?? (ordem.campo === campo ? (ordem.direcao === "desc" ? "asc" : "desc") : campo === "cnpj" ? "asc" : "desc")));
  const pagina = (n: number) => onGo(pageState(state, n), FORNECEDORES_HEADING);
  const abrir = (grupo: string) => onGo(grupoDocsState(state, grupo), "documentos-heading");

  let body: ReactNode;
  if (error) body = <Estado error={error} title="Não foi possível carregar os fornecedores" onRetry={recurso.retry} />;
  else if (!data) body = <LoadingState label="Carregando créditos por fornecedor" lines={5} className="border-t border-regua p-gutter" />;
  else if (data.total === 0) body = <EmptyState embedded title="Nenhum crédito com valor positivo neste recorte">Nenhum grupo é exibido; ausência não vira zero.</EmptyState>;
  else body = <>
    <div className="flex flex-wrap items-end gap-2 border-t border-regua px-gutter py-2.5 xl:hidden">
      <label className="grid gap-1 text-[13px] font-medium">Ordenar por
        <Select value={ordem.campo} className="w-auto min-w-44" onChange={(event) => ordenar(event.target.value, ordem.direcao as "asc" | "desc")}>
          {GRUPO_SORT.map((campo) => <option key={campo} value={campo}>{GRUPO_SORT_LABEL[campo]}</option>)}
        </Select>
      </label>
      <label className="grid gap-1 text-[13px] font-medium">Direção
        <Select value={ordem.direcao} className="w-auto min-w-36" onChange={(event) => ordenar(ordem.campo, event.target.value === "asc" ? "asc" : "desc")}>
          <option value="desc">Decrescente</option><option value="asc">Crescente</option>
        </Select>
      </label>
    </div>
    <div className="hidden xl:block"><FornecedoresTabela dados={data} state={state} onSort={(campo) => ordenar(campo)} onGrupo={abrir} /></div>
    <div className="xl:hidden"><FornecedoresCartoes dados={data} onGrupo={abrir} /></div>
    <Pager label="Paginação dos fornecedores">
      <p className="m-0 mr-auto tabular" role="status">Página {data.pagina} de {data.totalPaginas} · {data.total} {data.total === 1 ? "grupo" : "grupos"}</p>
      <PageStep dir="prev" disabled={recurso.loading || data.pagina <= 1} onClick={() => pagina(data.pagina - 1)} />
      <PageList>{pageItems(data.pagina, data.totalPaginas).map((entry, index) => entry === "gap"
        ? <PageGap key={`gap-${index}`} />
        : <PageNumber key={entry} page={entry} current={entry === data.pagina} onClick={() => entry !== data.pagina && pagina(entry)} />)}</PageList>
      <PageStep dir="next" disabled={recurso.loading || data.pagina >= data.totalPaginas} onClick={() => pagina(data.pagina + 1)} />
    </Pager>
    <Notas itens={[
      "Fornecedor identificado por precedência: recolhimentos da Receita (niFornecedor pela chave), depois SAP, depois o emitente da chave de acesso (só modelos 55 e 65). Fontes em desacordo: vale a de maior precedência e o grupo recebe o selo “Fontes divergentes”.",
      "Só entradas com algum valor positivo; documento em conflito de versão fica fora. A soma dos grupos de todas as páginas é o total do rodapé.",
      "% de apropriação = apropriado ÷ apurado dos mesmos documentos; participação = a apropriar do grupo ÷ total a apropriar. Duas casas, arredondamento comercial.",
      "A pendência mostra o que falta apropriar no retorno da Receita; não indica atraso nem inadimplência do fornecedor. Calculado pela aplicação; regra do Fiscal revisável, não aprovada.",
    ]} />
  </>;

  const aviso = data ? IDENTIFICACAO_TEXTO[data.identificacao.recolhimentos] : null;
  return <Secao id={FORNECEDORES_HEADING} busy={recurso.loading} title={<>Por fornecedor {data && <span className="text-sm font-normal text-muted-foreground">· <span className="tabular">{data.total}</span> {data.total === 1 ? "grupo" : "grupos"}</span>}</>}
    description="Créditos das entradas agrupados pelo CNPJ do fornecedor, com os filtros aplicados. Disponível = saldo credor; pendente = a apropriar.">
    {(aviso || (data && coberturaIncompleta(data.contexto))) && <div className="grid gap-2 border-t border-regua px-gutter py-2.5">
      {aviso && <Alert tone={data?.identificacao.recolhimentos === "PENDENTE_HISTORICO" ? "warning" : "info"}>{aviso}</Alert>}
      {data && coberturaIncompleta(data.contexto) && <Alert tone="warning">Cobertura da Receita para créditos não declarada completa: os grupos usam só os documentos já gravados e podem mudar.</Alert>}
    </div>}
    {body}
  </Secao>;
}

// ---- Por idade ----

export const IDADE_HEADING = "idade-heading";
const BASES: { id: "saldo_credor" | "a_apropriar"; titulo: string }[] = [
  { id: "saldo_credor", titulo: "Saldo credor (disponível)" }, { id: "a_apropriar", titulo: "A apropriar (pendente)" },
];

function linhasDaBase(base: BaseIdade) {
  return [...base.faixas.map((faixa) => ({ id: faixa.id, valor: faixa.valor, documentos: faixa.documentos })),
    { id: "SEM_IDADE", valor: base.semIdade.valor, documentos: base.semIdade.documentos }];
}

function ValorFaixa({ valor, documentos }: { valor: string | null; documentos: number }) {
  if (documentos === 0) return <span className="text-muted-foreground">—<span className="sr-only">sem documentos</span></span>;
  return <Dinheiro valor={valor} />;
}

function VerFaixa({ faixa, base, documentos, onGo }: { faixa: string; base: string; documentos: number; onGo(): void }) {
  if (documentos === 0) return null;
  return <Button variant="outline" size="sm" onClick={onGo}>Ver documentos<span className="sr-only"> de {faixaTexto(faixa)}, {base}</span></Button>;
}

function BaseIdadeBloco({ base, titulo, onFaixa }: { base: BaseIdade; titulo: string; onFaixa(faixa: string): void }) {
  const linhas = linhasDaBase(base);
  const headingId = `idade-${base.indicador}`;
  return <section aria-labelledby={headingId} className="min-w-0">
    <h3 id={headingId} className="m-0 border-t border-regua bg-folha-2 px-gutter py-1.5 text-[13px] font-semibold text-tinta-2">{titulo}</h3>
    {base.total === null ? <p className="m-0 border-t border-regua px-gutter py-3 text-[13px] text-muted-foreground">Nenhum documento com valor positivo nesta base: total não informado.</p> : <>
      <ul aria-label={`Faixas de idade, ${titulo}`} className="m-0 list-none divide-y divide-regua border-t border-regua p-0 md:hidden">
        {linhas.map((linha) => <li key={linha.id} className="grid gap-1.5 px-gutter py-2.5 text-[13px]">
          <div className="flex items-baseline justify-between gap-3"><span className="font-medium">{faixaTexto(linha.id)}</span>
            <span className="text-right tabular"><ValorFaixa valor={linha.valor} documentos={linha.documentos} /></span></div>
          <div className="flex items-center justify-between gap-3 text-muted-foreground"><span className="tabular">{linha.documentos} {linha.documentos === 1 ? "documento" : "documentos"}</span>
            <VerFaixa faixa={linha.id} base={titulo} documentos={linha.documentos} onGo={() => onFaixa(linha.id)} /></div>
        </li>)}
        <li className="flex items-baseline justify-between gap-3 bg-folha-2 px-gutter py-2.5 text-[13px] font-semibold"><span>Total</span>
          <span className="tabular">{valueText(base.total)} · {base.documentos} {base.documentos === 1 ? "documento" : "documentos"}</span></li>
      </ul>
      <div role="region" aria-labelledby={headingId} tabIndex={0} className="hidden overflow-x-auto border-t border-regua md:block">
        <Table className="text-sm">
          <caption className="sr-only">{titulo} por faixa de idade</caption>
          <TableHeader>
            <TableRow className="border-b border-regua bg-folha-2 hover:bg-folha-2">
              <TableHead scope="col" className="pl-gutter">Faixa</TableHead>
              <TableHead scope="col" className="text-right">Valor</TableHead>
              <TableHead scope="col" className="text-right">Documentos</TableHead>
              <TableHead scope="col" className="pr-gutter text-right"><span className="sr-only">Ações</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {linhas.map((linha) => <TableRow key={linha.id} className="border-b border-regua">
              <TableHead scope="row" className="h-11 pl-gutter font-medium">{faixaTexto(linha.id)}</TableHead>
              <TableCell className="text-right tabular"><ValorFaixa valor={linha.valor} documentos={linha.documentos} /></TableCell>
              <TableCell className="text-right tabular">{linha.documentos}</TableCell>
              <TableCell className="pr-gutter text-right"><VerFaixa faixa={linha.id} base={titulo} documentos={linha.documentos} onGo={() => onFaixa(linha.id)} /></TableCell>
            </TableRow>)}
          </TableBody>
          <TableFooter>
            <TableRow className="hover:bg-folha-2">
              <TableHead scope="row" className="pl-gutter font-semibold">Total</TableHead>
              <TableCell className="text-right tabular font-semibold">{valueText(base.total)}</TableCell>
              <TableCell className="text-right tabular font-semibold">{base.documentos}</TableCell>
              <TableCell className="pr-gutter" />
            </TableRow>
          </TableFooter>
        </Table>
      </div>
    </>}
  </section>;
}

export function IdadeSection({ state, onGo }: { state: RelState; onGo(next: RelState, focus?: string): void }) {
  const recurso = useKeyed(idadePath(state), (signal) => fetchIdade(state, signal));
  const { data, error } = recurso;
  let body: ReactNode;
  if (error) body = <Estado error={error} title="Não foi possível carregar as faixas de idade" onRetry={recurso.retry} />;
  else if (!data) body = <LoadingState label="Carregando faixas de idade" lines={5} className="border-t border-regua p-gutter" />;
  else body = <>
    {coberturaIncompleta(data.contexto) && <div className="border-t border-regua px-gutter py-2.5"><Alert tone="warning">Cobertura da Receita para créditos não declarada completa: as faixas usam só os documentos já gravados e podem mudar.</Alert></div>}
    <div className="grid xl:grid-cols-2 xl:divide-x xl:divide-regua">
      {BASES.map((item) => <BaseIdadeBloco key={item.id} base={data.bases[item.id]} titulo={item.titulo}
        onFaixa={(faixa) => onGo(faixaDocsState(state, item.id, faixa), "documentos-heading")} />)}
    </div>
    <Notas itens={[
      <>Idade = dias civis de Brasília entre a menor data de emissão do documento e o corte <span className="tabular">{formatInstant(data.referencia)}</span>. Sem emissão, ou emissão depois do corte, fica em “Sem idade”.</>,
      "Só documentos com valor positivo na base; as faixas mais “Sem idade” somam o total de cada base. As duas bases não são somadas entre si.",
      "Idade não indica atraso nem inadimplência. Calculado pela aplicação; regra do Fiscal revisável, não aprovada.",
    ]} />
  </>;
  return <Secao id={IDADE_HEADING} busy={recurso.loading} title="Por idade"
    description="Saldo credor e valor a apropriar das entradas por faixa de dias desde a emissão, com os filtros aplicados.">
    {body}
  </Secao>;
}

// ---- Evolução ----

export const EVOLUCAO_HEADING = "evolucao-heading";

function CoberturaPa({ linha }: { linha: EvolucaoLinha }) {
  if (!linha.cobertura) return <span className="text-muted-foreground">Sem dados</span>;
  return <span>{COBERTURA_LABEL[linha.cobertura.situacao] ?? "Não reconhecida"}</span>;
}

export function EvolucaoSection({ state }: { state: RelState }) {
  const recurso = useKeyed(evolucaoPath(state), (signal) => fetchEvolucao(state, signal));
  const { data, error } = recurso;
  let body: ReactNode;
  if (error) body = <Estado error={error} title="Não foi possível carregar a evolução" onRetry={recurso.retry} />;
  else if (!data) body = <LoadingState label="Carregando a evolução por PA" lines={5} className="border-t border-regua p-gutter" />;
  else if (data.pas.length === 0) body = <EmptyState embedded title="Nenhum PA com dados no intervalo" />;
  else body = <>
    <ul aria-label="Evolução por PA" className="m-0 grid list-none gap-px border-t border-regua bg-regua p-0 md:grid-cols-2 xl:hidden">
      {data.pas.map((linha) => <li key={linha.pa} className="grid content-start gap-2 bg-folha px-gutter py-3">
        <h3 className="m-0 text-sm font-semibold tabular">{formatPa(linha.pa)}</h3>
        <dl className="m-0 grid gap-1 text-[13px]">
          <Par rotulo="Apurado"><Dinheiro valor={linha.apurado} /></Par>
          <Par rotulo="Apropriado"><Dinheiro valor={linha.apropriado} /></Par>
          <Par rotulo="% de apropriação">{percentualTexto(linha.percentualApropriacao)}</Par>
          <Par rotulo="A apropriar"><Dinheiro valor={linha.aApropriar} /></Par>
          <Par rotulo="Saldo credor"><Dinheiro valor={linha.saldoCredor} /></Par>
          <Par rotulo="Cobertura"><CoberturaPa linha={linha} /></Par>
        </dl>
      </li>)}
      {data.pas.length % 2 === 1 && <li aria-hidden className="hidden bg-folha md:block xl:hidden" />}
    </ul>
    <div role="region" aria-labelledby={EVOLUCAO_HEADING} tabIndex={0} className="hidden overflow-x-auto border-t border-regua xl:block">
      <Table className="text-sm">
        <caption className="sr-only">Evolução dos créditos por PA, no mesmo corte, sem total entre PAs</caption>
        <TableHeader>
          <TableRow className="border-b border-regua bg-folha-2 hover:bg-folha-2">
            <TableHead scope="col" className="pl-gutter">PA</TableHead>
            <TableHead scope="col" className="text-right">Apurado</TableHead>
            <TableHead scope="col" className="text-right">Apropriado</TableHead>
            <TableHead scope="col" className="text-right">% de apropriação</TableHead>
            <TableHead scope="col" className="text-right">A apropriar</TableHead>
            <TableHead scope="col" className="text-right">Saldo credor</TableHead>
            <TableHead scope="col" className="pr-gutter">Cobertura</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.pas.map((linha) => <TableRow key={linha.pa} className="border-b border-regua last:border-b-0">
            <TableHead scope="row" className="h-11 pl-gutter font-medium tabular">{formatPa(linha.pa)}</TableHead>
            <TableCell className="text-right tabular"><Dinheiro valor={linha.apurado} /></TableCell>
            <TableCell className="text-right tabular"><Dinheiro valor={linha.apropriado} /></TableCell>
            <TableCell className="text-right tabular">{percentualTexto(linha.percentualApropriacao)}</TableCell>
            <TableCell className="text-right tabular"><Dinheiro valor={linha.aApropriar} /></TableCell>
            <TableCell className="text-right tabular"><Dinheiro valor={linha.saldoCredor} /></TableCell>
            <TableCell className="pr-gutter"><CoberturaPa linha={linha} /></TableCell>
          </TableRow>)}
        </TableBody>
      </Table>
    </div>
    <Notas itens={[
      "Cada PA é um estoque próprio: não há total entre PAs.",
      <>Todos os PAs lidos no mesmo corte de conhecimento da Receita: <span className="tabular">{formatInstant(data.corte)}</span>.</>,
      "A cobertura da Receita é declarada por feed, não por PA: a mesma situação vale para todos os PAs.",
      "Calculado pela aplicação; regra do Fiscal revisável, não aprovada.",
    ]} />
  </>;
  return <Secao id={EVOLUCAO_HEADING} busy={recurso.loading} title="Evolução"
    description={<>Créditos por PA, até 12 PAs terminando em <span className="tabular">{formatPa(state.pa)}</span>, só o lado da Receita.</>}>
    {body}
  </Secao>;
}
