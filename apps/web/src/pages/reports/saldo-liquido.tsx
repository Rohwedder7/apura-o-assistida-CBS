import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Alert, Panel } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatInstant } from "@/lib/coverage";
import { formatPa } from "@/lib/demo";
import { formatMoney } from "@/lib/money";
import {
  COBERTURA_LABEL, erroRelatorio, fetchPosicao, liquidoSinalTexto, liquidoTexto, type MemoriaCalculo, PARCELA_LABEL, posicaoPath,
  type PosicaoLinha, type RelState, RESSALVA_LABEL, type SaldoLiquido, valueText,
} from "@/lib/relatorios";
import { useResource } from "@/lib/use-resource";
import { cn } from "@/lib/utils";

/**
 * SPEC 04E · S4: saldo líquido do período (Σ saldo devedor − Σ saldo credor), calculado pela aplicação, à parte das
 * parcelas (nunca somado com elas). Positivo = a pagar; negativo = saldo credor líquido; não é valor a recolher.
 * Valor exato em texto; indisponível sempre com o motivo; aviso de cobertura incompleta visível; memória de cálculo
 * em `<details>` (teclado e leitor de tela).
 */
export function SaldoLiquidoBlock({ item }: { item: SaldoLiquido }) {
  const memoria = item.memoriaCalculo;
  return <section aria-labelledby="saldo-liquido-heading" className="border-t border-regua">
    <div className="grid gap-1 px-gutter py-3">
      <h3 id="saldo-liquido-heading" className="m-0 text-[13px] font-medium text-tinta-2">{item.rotulo}</h3>
      <p className={cn("m-0 tabular text-lg leading-7 font-semibold", item.valor === null && "text-base font-medium text-muted-foreground")}>
        {liquidoTexto(item)}
      </p>
      <p className="m-0 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        {item.sinal && <><span className="font-medium text-tinta-2">{liquidoSinalTexto(item.sinal)}</span><span aria-hidden>·</span></>}
        <span>Calculado pela aplicação</span><span aria-hidden>·</span><span>Regra do Fiscal revisável, não aprovada</span>
      </p>
      {item.avisos.includes("COBERTURA_INCOMPLETA") && <Alert tone="warning" className="mt-1.5">
        Cobertura da Receita não declarada completa: o saldo líquido usa só os documentos já gravados e pode mudar com novos arquivos.
      </Alert>}
      {item.ressalvas.map((code) => <p key={code} className="m-0 text-xs text-warning">{RESSALVA_LABEL[code] ?? "Com ressalva."}</p>)}
    </div>
    <MemoriaCalculoDetails memoria={memoria} />
  </section>;
}

function MemoriaCalculoDetails({ memoria }: { memoria: MemoriaCalculo }) {
  const fora = memoria.documentosFora;
  const cobertura = (lado: "entrada" | "saida") => COBERTURA_LABEL[memoria.cobertura[lado].situacao] ?? "Não reconhecida";
  return <details className="group border-t border-regua">
    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-gutter text-sm font-medium text-brand [&::-webkit-details-marker]:hidden">
      <ChevronRight size={16} aria-hidden className="shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
      Memória de cálculo do saldo líquido
    </summary>
    <dl className="m-0 grid gap-x-6 gap-y-2 border-t border-regua px-gutter py-3 text-[13px] sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
      <dt className="font-medium">Fórmula</dt><dd className="m-0 text-muted-foreground">{memoria.formula}</dd>
      <dt className="font-medium">Campos oficiais</dt>
      <dd className="m-0 grid gap-0.5 text-muted-foreground">{memoria.camposOficiais.map((campo) => <code key={campo} className="font-mono text-[12px] [overflow-wrap:anywhere]">{campo}</code>)}</dd>
      <dt className="font-medium">Parcelas</dt>
      <dd className="m-0 grid gap-0.5">{memoria.parcelas.map((parcela) => <span key={parcela.medida}>
        {PARCELA_LABEL[parcela.medida]}: <span className="tabular font-medium">{valueText(parcela.valor)}</span></span>)}</dd>
      <dt className="font-medium">Escopo</dt>
      <dd className="m-0 text-muted-foreground">PA <span className="tabular">{formatPa(memoria.escopo.pa)}</span>, período completo (os filtros da tabela não se aplicam)</dd>
      <dt className="font-medium">Corte</dt><dd className="m-0 tabular text-muted-foreground">{formatInstant(memoria.corte)}</dd>
      <dt className="font-medium">Cobertura da Receita</dt>
      <dd className="m-0 text-muted-foreground">Créditos {cobertura("entrada").toLowerCase()}; débitos {cobertura("saida").toLowerCase()}</dd>
      <dt className="font-medium">Documentos</dt>
      <dd className="m-0 text-muted-foreground">
        <span className="tabular">{memoria.documentosIncluidos.debitos}</span> de débito e <span className="tabular">{memoria.documentosIncluidos.creditos}</span> de crédito incluídos;
        fora do cálculo: <span className="tabular">{fora.conflito}</span> em conflito de versão, <span className="tabular">{fora.semValor}</span> sem valor da Receita
        e <span className="tabular">{fora.ambiguo}</span> ambíguos
      </dd>
      <dt className="font-medium">Limitação</dt><dd className="m-0 text-muted-foreground">{memoria.limitacao}</dd>
      <dt className="font-medium">Aprovação fiscal</dt><dd className="m-0 text-muted-foreground">Não aprovada (versão do motor <span className="tabular">{memoria.versaoDoMotor}</span>)</dd>
    </dl>
  </details>;
}

const POSICAO_HEADING = "posicao-heading";

function PosicaoGrupo({ titulo, itens }: { titulo: string; itens: [string, ReactNode][] }) {
  return <div className="grid gap-1">
    <p className="m-0 text-xs font-medium text-tinta-2">{titulo}</p>
    <dl className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1">
      {itens.map(([rotulo, valor]) => <div key={rotulo} className="contents">
        <dt className="text-muted-foreground">{rotulo}</dt><dd className="m-0 text-right tabular">{valor}</dd>
      </div>)}
    </dl>
  </div>;
}

function Liquido({ linha }: { linha: PosicaoLinha }) {
  const item = linha.estoque.saldoLiquido;
  if (item.valor === null) return <span className="text-muted-foreground">{linha.situacao === "sem_dados" ? "Sem dados no corte" : liquidoTexto(item)}</span>;
  return <span className="grid justify-items-end"><span className="font-medium">{formatMoney(item.valor)}</span>
    <span className="text-xs text-muted-foreground">{liquidoSinalTexto(item.sinal)}</span></span>;
}

/**
 * SPEC 04E · S5: posição por competência dos últimos 12 PAs até o escolhido, todos no mesmo corte. Estoque (saldo no
 * corte) e movimento (apurado no PA) lado a lado, nunca somados, sem total entre PAs. Tabela simples (os gráficos são
 * da 05M); a região rola na horizontal em telas estreitas, nunca a página.
 */
export function PosicaoCompetencia({ state }: { state: RelState }) {
  const posicao = useResource((signal) => fetchPosicao(state, signal), [posicaoPath(state)]);
  const { data, error } = posicao;
  let body;
  if (error) body = <ErrorState embedded {...erroRelatorio(error, "Não foi possível carregar a posição por competência")} onRetry={posicao.retry} />;
  else if (!data) body = <LoadingState label="Carregando a posição por competência" className="p-gutter" />;
  else if (data.pas.length === 0) body = <EmptyState embedded title="Nenhum PA com dados no intervalo" />;
  else body = <>
    <ul className="m-0 list-none divide-y divide-regua p-0 md:hidden" aria-label="Posição por competência por PA">
      {data.pas.map((linha) => <li key={linha.pa} className="grid gap-2 px-gutter py-3 text-sm">
        <h3 className="m-0 text-sm font-semibold tabular">{formatPa(linha.pa)}</h3>
        <PosicaoGrupo titulo="Estoque no corte" itens={[["Saldo devedor", valueText(linha.estoque.debitoSaldo)],
          ["Saldo credor", valueText(linha.estoque.creditoSaldo)], ["Saldo líquido", <Liquido key="l" linha={linha} />]]} />
        <PosicaoGrupo titulo="Movimento do PA" itens={[["Débito apurado", valueText(linha.movimento.debitoApurado)],
          ["Crédito apurado", valueText(linha.movimento.creditoApurado)]]} />
      </li>)}
    </ul>
    <div role="region" aria-label="Tabela da posição por competência" tabIndex={0} className="hidden overflow-x-auto md:block">
      <Table className="tabular text-sm">
        <caption className="sr-only">Posição por competência: estoque no corte e movimento do PA, sem total</caption>
        <TableHeader>
          <TableRow className="border-b border-regua bg-folha-2">
            <TableHead rowSpan={2} scope="col" className="align-bottom">PA</TableHead>
            <TableHead colSpan={3} scope="colgroup" className="border-l border-regua text-center">Estoque no corte</TableHead>
            <TableHead colSpan={2} scope="colgroup" className="border-l border-regua text-center">Movimento do PA</TableHead>
          </TableRow>
          <TableRow className="border-b border-regua bg-folha-2">
            <TableHead scope="col" className="border-l border-regua text-right">Saldo devedor</TableHead>
            <TableHead scope="col" className="text-right">Saldo credor</TableHead>
            <TableHead scope="col" className="text-right">Saldo líquido</TableHead>
            <TableHead scope="col" className="border-l border-regua text-right">Débito apurado</TableHead>
            <TableHead scope="col" className="text-right">Crédito apurado</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.pas.map((linha) => <TableRow key={linha.pa} className="border-b border-regua last:border-b-0">
            <TableHead scope="row" className="font-medium">{formatPa(linha.pa)}</TableHead>
            <TableCell className="border-l border-regua text-right">{valueText(linha.estoque.debitoSaldo)}</TableCell>
            <TableCell className="text-right">{valueText(linha.estoque.creditoSaldo)}</TableCell>
            <TableCell className="text-right"><Liquido linha={linha} /></TableCell>
            <TableCell className="border-l border-regua text-right">{valueText(linha.movimento.debitoApurado)}</TableCell>
            <TableCell className="text-right">{valueText(linha.movimento.creditoApurado)}</TableCell>
          </TableRow>)}
        </TableBody>
      </Table>
    </div>
    <ul className="m-0 grid list-disc gap-1 border-t border-regua py-3 pr-gutter pl-[calc(var(--gutter)+1rem)] text-[13px] text-muted-foreground">
      <li>Estoque e movimento não são somados entre si, e não há total entre PAs.</li>
      <li>Todos os PAs lidos no mesmo corte de conhecimento da Receita: <span className="tabular">{formatInstant(data.corte)}</span>.</li>
      {data.limitacoes.includes("COBERTURA_POR_FEED_SEM_PA") && <li>A cobertura da Receita é declarada por feed, não por PA: a mesma situação vale para todos os PAs da tabela.</li>}
      <li>Calculado pela aplicação; regra do Fiscal revisável, não aprovada.</li>
    </ul>
  </>;
  return <Panel title="Posição por competência" headingId={POSICAO_HEADING} aria-busy={posicao.loading} bodyClassName="p-0"
    description={<>Até 12 PAs terminando em <span className="tabular">{formatPa(state.pa)}</span>, só o lado da Receita.</>}>
    {body}
  </Panel>;
}
