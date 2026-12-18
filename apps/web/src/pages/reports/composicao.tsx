import type { ReactNode } from "react";
import { EmptyState, LoadingState } from "@/components/states";
import { Alert } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { RelState } from "@/lib/relatorios";
import { type Composicao, composicaoPath, fetchComposicao, omitidoTexto } from "@/lib/relatorios-caixa";
import { cn } from "@/lib/utils";
import { Dinheiro, Estado, Notas, Par, Secao, useKeyed } from "./creditos";

/**
 * SPEC 05L · Débitos > Composição: Σ de cada campo informado pela Receita por origem e modelo, sem fórmula entre
 * colunas (o servidor soma; Σ = indicadores do resumo). Campo que nenhum registro informa = "Não informado".
 */

export const COMPOSICAO_HEADING = "composicao-heading";
const CELL = "h-11 border-b border-regua px-2 py-1.5 text-right tabular";

function Valor({ valor, omitidos, registros }: { valor: string | null; omitidos: number; registros: number }) {
  const nota = valor === null ? null : omitidoTexto(omitidos, registros);
  return <span className="inline-grid justify-items-end"><Dinheiro valor={valor} />{nota && <span className="text-xs font-normal whitespace-nowrap text-muted-foreground">{nota}</span>}</span>;
}
const registrosTotais = (dados: Composicao) => dados.grupos.reduce((soma, g) => soma + g.registros, 0);

function Tabela({ dados }: { dados: Composicao }) {
  return <div role="region" aria-labelledby={COMPOSICAO_HEADING} tabIndex={0} className="overflow-x-auto border-t border-regua">
    <Table className="border-separate border-spacing-0 text-sm">
      <caption className="sr-only">Composição dos débitos por origem e modelo</caption>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead scope="col" className="h-10 bg-folha-2 pl-gutter text-[13px]">Origem · modelo</TableHead>
          <TableHead scope="col" className="h-10 bg-folha-2 px-2 text-right text-[13px]">Documentos</TableHead>
          {dados.campos.map((c) => <TableHead key={c.campo} scope="col" className="h-10 bg-folha-2 px-2 text-right text-[13px] whitespace-normal">{c.rotulo}</TableHead>)}
        </TableRow>
      </TableHeader>
      <TableBody>
        {dados.grupos.map((g) => <TableRow key={`${g.origem}-${g.modelo}`} className="hover:bg-mesa">
          <TableHead scope="row" className="h-11 border-b border-regua pl-gutter text-left font-medium text-foreground tabular">Origem {g.origem} · modelo {g.modelo}</TableHead>
          <TableCell className={CELL}>{g.documentos}</TableCell>
          {dados.campos.map((c) => <TableCell key={c.campo} className={CELL}><Valor valor={g.valores[c.campo]} omitidos={g.omitidosZero[c.campo]} registros={g.registros} /></TableCell>)}
        </TableRow>)}
      </TableBody>
      <TableFooter>
        <TableRow className="hover:bg-transparent">
          <TableHead scope="row" className="border-t border-regua-forte bg-folha-2 py-2 pl-gutter text-left text-[13px] font-semibold text-foreground">Total</TableHead>
          <TableCell className="border-t border-regua-forte bg-folha-2 px-2 py-2 text-right tabular font-semibold">{dados.documentos}</TableCell>
          {dados.campos.map((c) => <TableCell key={c.campo} className={cn("border-t border-regua-forte bg-folha-2 px-2 py-2 text-right tabular font-semibold")}><Valor valor={dados.totais[c.campo]} omitidos={dados.omitidosZero[c.campo]} registros={registrosTotais(dados)} /></TableCell>)}
        </TableRow>
      </TableFooter>
    </Table>
  </div>;
}

function Cartoes({ dados }: { dados: Composicao }) {
  return <>
    <ul aria-label="Composição por origem e modelo" className="m-0 grid list-none gap-px border-t border-regua bg-regua p-0 md:grid-cols-2">
      {dados.grupos.map((g) => <li key={`${g.origem}-${g.modelo}`} className="grid content-start gap-2 bg-folha px-gutter py-3">
        <h3 className="m-0 text-sm font-semibold tabular">Origem {g.origem} · modelo {g.modelo}</h3>
        <dl className="m-0 grid gap-1 text-[13px]">
          <Par rotulo="Documentos">{g.documentos}</Par>
          {dados.campos.map((c) => <Par key={c.campo} rotulo={c.rotulo}><Valor valor={g.valores[c.campo]} omitidos={g.omitidosZero[c.campo]} registros={g.registros} /></Par>)}
        </dl>
      </li>)}
      {dados.grupos.length % 2 === 1 && <li aria-hidden className="hidden bg-folha md:block" />}
    </ul>
    <section aria-label="Total da composição" className="border-t border-regua bg-folha-2 px-gutter py-3">
      <h3 className="m-0 mb-1 text-[13px] font-semibold">Total <span className="font-normal text-muted-foreground">({dados.documentos} {dados.documentos === 1 ? "documento" : "documentos"})</span></h3>
      <dl className="m-0 grid gap-1 text-[13px] sm:grid-cols-2 sm:gap-x-6">
        {dados.campos.map((c) => <Par key={c.campo} rotulo={c.rotulo}><Valor valor={dados.totais[c.campo]} omitidos={dados.omitidosZero[c.campo]} registros={registrosTotais(dados)} /></Par>)}
      </dl>
    </section>
  </>;
}

export function ComposicaoSection({ state }: { state: RelState }) {
  const recurso = useKeyed(composicaoPath(state), (signal) => fetchComposicao(state, signal));
  const { data, error } = recurso;
  let body: ReactNode;
  if (error) body = <Estado error={error} title="Não foi possível carregar a composição dos débitos" onRetry={recurso.retry} />;
  else if (!data) body = <LoadingState label="Carregando a composição dos débitos" lines={4} className="border-t border-regua p-gutter" />;
  else if (data.grupos.length === 0) body = <EmptyState embedded title="Nenhum débito da Receita neste PA">Nenhum total é exibido; ausência não vira zero.</EmptyState>;
  else body = <>
    {data.conflitos > 0 && <div className="border-t border-regua px-gutter py-2.5"><Alert tone="warning"><span className="tabular">{data.conflitos}</span> {data.conflitos === 1 ? "documento em conflito de versão fica" : "documentos em conflito de versão ficam"} fora da composição.</Alert></div>}
    <div className="hidden xl:block"><Tabela dados={data} /></div>
    <div className="xl:hidden"><Cartoes dados={data} /></div>
    <Notas itens={[
      "Soma de cada campo informado pela Receita, por origem e modelo do registro; nenhuma coluna é calculada a partir das outras. O total de cada campo é o mesmo dos indicadores acima.",
      "Campo ausente em todos os registros aparece como “Não informado”; campo omitido no arquivo entra como 0,00 e é marcado “omitido na fonte”, como nos indicadores.",
      "Calculado pela aplicação; regra do Fiscal revisável, não aprovada.",
    ]} />
  </>;
  return <Secao id={COMPOSICAO_HEADING} busy={recurso.loading} title="Composição dos débitos"
    description="Apurado, excedente, inexigível, suspenso, pagamento antecipado, extinto e saldo devedor por origem e modelo, sem filtros (período inteiro).">
    {body}
  </Secao>;
}
