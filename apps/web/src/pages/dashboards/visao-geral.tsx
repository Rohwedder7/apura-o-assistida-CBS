import { type DashState, drillIndicador, drillSaldoLiquido, type LinhaSerie, type Serie } from "@/lib/dashboards";
import { liquidoMotivoTexto, liquidoSinalTexto } from "@/lib/relatorios";
import { AvisosPa, ContextoDash, LinhaPainel, type PontoPa, TabelaPorPa } from "./comum";
import { KpiCard, KpiGrid } from "./kpi";

export const pontos = (serie: Serie, valor: (linha: LinhaSerie) => string | null): PontoPa[] =>
  serie.pas.map((linha) => ({ pa: linha.pa, valor: valor(linha), semDados: linha.situacao === "sem_dados" }));
export const linhaAtual = (serie: Serie) => serie.pas.find((linha) => linha.pa === serie.contexto.pa);
export const linhasTabela = (serie: Serie) => serie.pas.map((linha) => ({ ...linha, semDados: linha.situacao === "sem_dados" }));

/** Props comuns dos KPIs do PA escolhido (valor, lacuna e comparação com o mês anterior). */
export function kpiProps(serie: Serie, id: string, valor: string | null) {
  const atual = linhaAtual(serie);
  return {
    valor, semDados: !atual || atual.situacao === "sem_dados", comparacao: serie.comparacao.itens[id],
    paAnterior: serie.comparacao.paAnterior, paCalendario: serie.comparacao.paAnteriorCalendario,
  };
}

/**
 * Aba A · Visão geral: movimento do PA e estoque no corte em grupos separados (nunca somados), cada KPI com delta e
 * drill; linhas por PA em painéis separados (uma série cada) e a tabela por PA, sem total entre PAs.
 */
export function VisaoGeral({ state, serie }: { state: DashState; serie: Serie }) {
  const atual = linhaAtual(serie);
  const c = atual?.credito;
  const d = atual?.debito;
  const liquido = atual?.saldoLiquido;
  return <>
    <ContextoDash contexto={serie.contexto} />
    <AvisosPa contexto={serie.contexto} />
    <KpiGrid id="movimento-heading" titulo="Movimento do PA" descricao="Apurado e apropriado no período de apuração; não é somado ao estoque.">
      <KpiCard rotulo="Débito apurado" {...kpiProps(serie, "debito_apurado", d?.apurado ?? null)} href={drillIndicador(state, "debito_apurado")} />
      <KpiCard rotulo="Crédito apurado" {...kpiProps(serie, "credito_apurado", c?.apurado ?? null)} href={drillIndicador(state, "credito_apurado")} />
      <KpiCard rotulo="Crédito apropriado pela Receita" {...kpiProps(serie, "credito_apropriado", c?.apropriado ?? null)} href={drillIndicador(state, "credito_apropriado")}
        nota="Apropriado não é saldo disponível." />
    </KpiGrid>
    <KpiGrid id="estoque-heading" titulo="Estoque no corte" descricao="Saldos conhecidos no corte; atualização na Receita não é liberação.">
      <KpiCard rotulo="Saldo credor disponível" {...kpiProps(serie, "credito_saldo", c?.saldoCredor ?? null)} href={drillIndicador(state, "credito_saldo")} />
      <KpiCard rotulo="A apropriar pendente" {...kpiProps(serie, "credito_a_apropriar", c?.aApropriar ?? null)} href={drillIndicador(state, "credito_a_apropriar")} />
      <KpiCard rotulo="Saldo devedor" {...kpiProps(serie, "debito_saldo", d?.saldo ?? null)} href={drillIndicador(state, "debito_saldo")}
        nota="Saldo devedor informado pela Receita (não é saldo exigível)." />
      <KpiCard rotulo="Saldo líquido do período" {...kpiProps(serie, "saldo_liquido", liquido?.valor ?? null)} href={drillSaldoLiquido(state)}
        nota={liquido ? (liquido.valor === null ? `Indisponível: ${liquidoMotivoTexto(liquido.motivo)}` : `${liquidoSinalTexto(liquido.sinal)}. Saldo devedor − saldo credor; não é DARF.`) : undefined} />
    </KpiGrid>
    <div className="grid gap-3 lg:grid-cols-2">
      <LinhaPainel id="linha-debito-apurado" titulo="Débito apurado" grupo="Movimento por PA" pa={state.pa}
        pontos={pontos(serie, (l) => l.debito.apurado)} href={drillIndicador(state, "debito_apurado")} />
      <LinhaPainel id="linha-credito-apurado" titulo="Crédito apurado" grupo="Movimento por PA" pa={state.pa}
        pontos={pontos(serie, (l) => l.credito.apurado)} href={drillIndicador(state, "credito_apurado")} />
      <LinhaPainel id="linha-saldo-devedor" titulo="Saldo devedor" grupo="Estoque por PA" pa={state.pa}
        pontos={pontos(serie, (l) => l.debito.saldo)} href={drillIndicador(state, "debito_saldo")} />
      <LinhaPainel id="linha-saldo-liquido" titulo="Saldo líquido do período" grupo="Estoque por PA (positivo = a pagar)" pa={state.pa}
        pontos={pontos(serie, (l) => l.saldoLiquido.valor)} href={drillSaldoLiquido(state)} />
    </div>
    <TabelaPorPa titulo="Indicadores por PA" id="tabela-pa-heading" linhas={linhasTabela(serie)} colunas={[
      { id: "debito_apurado", rotulo: "Débito apurado", valor: (l) => l.debito.apurado, href: (l) => drillIndicador(state, "debito_apurado", l.pa) },
      { id: "credito_apurado", rotulo: "Crédito apurado", valor: (l) => l.credito.apurado, href: (l) => drillIndicador(state, "credito_apurado", l.pa) },
      { id: "debito_saldo", rotulo: "Saldo devedor", valor: (l) => l.debito.saldo, href: (l) => drillIndicador(state, "debito_saldo", l.pa) },
      { id: "credito_saldo", rotulo: "Saldo credor", valor: (l) => l.credito.saldoCredor, href: (l) => drillIndicador(state, "credito_saldo", l.pa) },
      { id: "saldo_liquido", rotulo: "Saldo líquido", valor: (l) => l.saldoLiquido.valor, href: (l) => drillSaldoLiquido(state, l.pa) },
    ]} />
  </>;
}
