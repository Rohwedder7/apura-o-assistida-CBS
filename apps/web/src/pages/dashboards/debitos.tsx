import type { ReactNode } from "react";
import { EmptyState, LoadingState } from "@/components/states";
import { Alert } from "@/components/ui/card";
import { type DashState, drillComposicao, drillIndicador, drillPagamentos, fetchPagamentos, pagamentosPath, relBase, type Serie } from "@/lib/dashboards";
import { formatPa } from "@/lib/demo";
import { formatMoney } from "@/lib/money";
import { ComposicaoSection } from "../reports/composicao";
import { Estado, Par, Secao, useKeyed } from "../reports/creditos";
import { AvisosPa, ContextoDash, LinhaPainel, TabelaPorPa } from "./comum";
import { DrillButton } from "./drill";
import { KpiCard, KpiGrid } from "./kpi";
import { kpiProps, linhaAtual, linhasTabela, pontos } from "./visao-geral";

/** Pagamentos do PA em bloco próprio (Caixa, 05L): só os totais informados, nunca somados ao débito extinto. */
function Pagamentos({ state }: { state: DashState }) {
  const recurso = useKeyed(pagamentosPath(state), (signal) => fetchPagamentos(state, signal));
  const { data, error } = recurso;
  let body: ReactNode;
  if (error) body = <Estado error={error} title="Não foi possível carregar os pagamentos" onRetry={recurso.retry} />;
  else if (!data) body = <LoadingState label="Carregando os pagamentos" lines={3} className="border-t border-regua p-gutter" />;
  else if (!data.totais) body = <EmptyState embedded title={`Nenhum pagamento da Receita no PA ${formatPa(state.pa)}`}>Ausência de pagamento não é valor zero.</EmptyState>;
  else body = <div className="grid gap-3 border-t border-regua p-gutter">
    <dl className="m-0 grid max-w-xl gap-1 text-[13px] sm:grid-cols-2 sm:gap-x-6">
      <Par rotulo="Principal">{formatMoney(data.totais.principal)}</Par>
      <Par rotulo="Multa">{formatMoney(data.totais.multa)}</Par>
      <Par rotulo="Juros">{formatMoney(data.totais.juros)}</Par>
      <Par rotulo="Total informado">{formatMoney(data.totais.total)}</Par>
      <Par rotulo="Linhas de DARF">{data.total}</Par>
      <Par rotulo="Linhas que não fecham">{data.linhasQueNaoFecham}</Par>
    </dl>
    <div><DrillButton href={drillPagamentos(state)} contexto={`pagamentos do PA ${formatPa(state.pa)}`}>Ver pagamentos</DrillButton></div>
  </div>;
  return <Secao id="pagamentos-heading" busy={recurso.loading} title="Pagamentos do PA"
    description="Linhas de DARF pagas (RAD e PCONT) com os valores informados. Não são somadas ao débito extinto, que já reflete as extinções.">
    {body}
  </Secao>;
}

/** Aba D · Débitos: apurado, extinto, suspenso e saldo devedor; pagamentos à parte; comparativo mensal; composição. */
export function Debitos({ state, serie }: { state: DashState; serie: Serie }) {
  const d = linhaAtual(serie)?.debito;
  return <>
    <ContextoDash contexto={serie.contexto} />
    <AvisosPa contexto={serie.contexto} />
    <KpiGrid id="debitos-kpi-heading" titulo="Débitos do PA" descricao="Valores da Receita; apurado e extinto são movimento, suspenso e saldo devedor são posição no corte. Não somados entre si.">
      <KpiCard rotulo="Débito apurado" {...kpiProps(serie, "debito_apurado", d?.apurado ?? null)} href={drillIndicador(state, "debito_apurado")} />
      <KpiCard rotulo="Extinto" {...kpiProps(serie, "debito_extinto", d?.extinto ?? null)} href={drillIndicador(state, "debito_extinto")} />
      <KpiCard rotulo="Suspenso" {...kpiProps(serie, "debito_suspenso", d?.suspenso ?? null)} href={drillIndicador(state, "debito_suspenso")} />
      <KpiCard rotulo="Saldo devedor" {...kpiProps(serie, "debito_saldo", d?.saldo ?? null)} href={drillIndicador(state, "debito_saldo")}
        nota="Não é saldo exigível." />
    </KpiGrid>
    <Pagamentos state={state} />
    <div className="grid gap-3 lg:grid-cols-2">
      <LinhaPainel id="linha-deb-apurado" titulo="Débito apurado" grupo="Movimento por PA" pa={state.pa}
        pontos={pontos(serie, (l) => l.debito.apurado)} href={drillIndicador(state, "debito_apurado")} />
      <LinhaPainel id="linha-deb-saldo" titulo="Saldo devedor" grupo="Estoque por PA" pa={state.pa}
        pontos={pontos(serie, (l) => l.debito.saldo)} href={drillIndicador(state, "debito_saldo")} />
    </div>
    <TabelaPorPa titulo="Comparativo mensal dos débitos" id="debitos-pa-heading" linhas={linhasTabela(serie)} colunas={[
      { id: "apurado", rotulo: "Apurado", valor: (l) => l.debito.apurado, href: (l) => drillIndicador(state, "debito_apurado", l.pa) },
      { id: "extinto", rotulo: "Extinto", valor: (l) => l.debito.extinto, href: (l) => drillIndicador(state, "debito_extinto", l.pa) },
      { id: "suspenso", rotulo: "Suspenso", valor: (l) => l.debito.suspenso, href: (l) => drillIndicador(state, "debito_suspenso", l.pa) },
      { id: "saldo", rotulo: "Saldo devedor", valor: (l) => l.debito.saldo, href: (l) => drillIndicador(state, "debito_saldo", l.pa) },
    ]} />
    {linhaAtual(serie)?.situacao === "com_dados"
      ? <>
        <ComposicaoSection state={relBase(state, state.pa, "debitos")} />
        <div><DrillButton href={drillComposicao(state)} contexto={`composição dos débitos de ${formatPa(state.pa)}`}>Abrir a composição em Relatórios</DrillButton></div>
      </>
      : <Alert tone="info">Composição dos débitos indisponível: sem dados no PA {formatPa(state.pa)}.</Alert>}
  </>;
}
