import { type DashState, drillEstagio, drillIndicador, drillRestricao, percentualTexto, type Serie } from "@/lib/dashboards";
import { formatPa } from "@/lib/demo";
import { formatMoney } from "@/lib/money";
import { ESTAGIO_LABEL } from "@/lib/relatorios";
import { AvisosPa, BarrasLista, contagemBarra, ContextoDash, LinhaPainel, Painel, TabelaPorPa } from "./comum";
import { ValorDrill } from "./drill";
import { KpiCard, KpiGrid } from "./kpi";
import { kpiProps, linhaAtual, linhasTabela, pontos } from "./visao-geral";

const RESTRICOES = [
  ["credito_suspenso", "Suspenso", "suspenso"], ["credito_inapropriavel", "Inapropriável", "inapropriavel"],
  ["credito_prescrito", "Prescrito", "prescrito"], ["credito_inutilizavel", "Inutilizável", "inutilizavel"],
] as const;

/**
 * Aba B · Créditos: estágios do PA em barras (uma série), disponível × pendente em painéis lado a lado, % de
 * apropriação, sem/parcial/total, restrições (não somadas) e a evolução por PA.
 */
export function Creditos({ state, serie }: { state: DashState; serie: Serie }) {
  const atual = linhaAtual(serie);
  const c = atual?.credito;
  const a = atual?.apropriacao;
  const semDados = !atual || atual.situacao === "sem_dados";
  const pa = formatPa(state.pa);
  return <>
    <ContextoDash contexto={serie.contexto} />
    <AvisosPa contexto={serie.contexto} />
    <KpiGrid id="creditos-kpi-heading" titulo="Créditos do PA" descricao="Valores da Receita; apropriado não é disponível e a apropriar não é perda.">
      <KpiCard rotulo="Crédito apurado" {...kpiProps(serie, "credito_apurado", c?.apurado ?? null)} href={drillIndicador(state, "credito_apurado")} />
      <KpiCard rotulo="Apropriado pela Receita" {...kpiProps(serie, "credito_apropriado", c?.apropriado ?? null)} href={drillIndicador(state, "credito_apropriado")}
        nota={`Percentual de apropriação: ${semDados ? "sem dados no PA" : percentualTexto(c?.percentualApropriacao ?? null)}`} />
      <KpiCard rotulo="Saldo credor disponível" {...kpiProps(serie, "credito_saldo", c?.saldoCredor ?? null)} href={drillIndicador(state, "credito_saldo")} />
      <KpiCard rotulo="A apropriar pendente" {...kpiProps(serie, "credito_a_apropriar", c?.aApropriar ?? null)} href={drillIndicador(state, "credito_a_apropriar")} />
    </KpiGrid>
    <div className="grid gap-3 lg:grid-cols-2">
      <Painel id="estagios-heading" titulo={`Estágios do crédito em ${pa}`} grupo="Cada barra é um campo da Receita; não são somadas entre si">
        {semDados ? <p className="m-0 text-sm text-muted-foreground">Sem dados no PA.</p>
          : <BarrasLista titulo={`Estágios do crédito em ${pa}`} barras={[
            { id: "apurado", rotulo: "Apurado", valor: c?.apurado ?? null, href: drillIndicador(state, "credito_apurado") },
            { id: "apropriado", rotulo: "Apropriado", valor: c?.apropriado ?? null, href: drillIndicador(state, "credito_apropriado") },
            { id: "aApropriar", rotulo: "A apropriar", valor: c?.aApropriar ?? null, href: drillIndicador(state, "credito_a_apropriar") },
            { id: "saldoCredor", rotulo: "Saldo credor", valor: c?.saldoCredor ?? null, href: drillIndicador(state, "credito_saldo") },
          ]} />}
      </Painel>
      <Painel id="apropriacao-heading" titulo={`Situação da apropriação em ${pa}`} grupo="Documentos de crédito por estágio (documento em conflito fica fora)">
        {semDados || !a ? <p className="m-0 text-sm text-muted-foreground">Sem dados no PA.</p>
          : <BarrasLista titulo={`Situação da apropriação em ${pa}`} colunaValor="Documentos" barras={[
            contagemBarra("SEM", ESTAGIO_LABEL.SEM, a.sem, drillEstagio(state, "SEM")),
            contagemBarra("PARCIAL", ESTAGIO_LABEL.PARCIAL, a.parcial, drillEstagio(state, "PARCIAL")),
            contagemBarra("TOTAL", ESTAGIO_LABEL.TOTAL, a.total, drillEstagio(state, "TOTAL")),
            contagemBarra("NAO_INFORMADO", ESTAGIO_LABEL.NAO_INFORMADO, a.naoInformado, drillEstagio(state, "NAO_INFORMADO")),
          ]} />}
      </Painel>
    </div>
    <div className="grid gap-3 lg:grid-cols-2">
      <LinhaPainel id="linha-disponivel" titulo="Saldo credor disponível" grupo="Disponível por PA" pa={state.pa}
        pontos={pontos(serie, (l) => l.credito.saldoCredor)} href={drillIndicador(state, "credito_saldo")} />
      <LinhaPainel id="linha-pendente" titulo="A apropriar pendente" grupo="Pendente por PA" pa={state.pa}
        pontos={pontos(serie, (l) => l.credito.aApropriar)} href={drillIndicador(state, "credito_a_apropriar")} />
    </div>
    <div className="grid gap-3 lg:grid-cols-2">
      <LinhaPainel id="linha-percentual" titulo="Percentual de apropriação" grupo="Σ apropriado ÷ Σ apurado por PA" pa={state.pa}
        pontos={pontos(serie, (l) => l.credito.percentualApropriacao)} formatar={(v) => percentualTexto(v)} href={drillIndicador(state, "credito_apropriado")} />
      <Painel id="restricoes-heading" titulo={`Restrições em ${pa}`} grupo="Uma por vez: não são somadas entre si">
        {semDados ? <p className="m-0 text-sm text-muted-foreground">Sem dados no PA.</p>
          : <dl className="m-0 grid gap-0 text-[13px]">
            {RESTRICOES.map(([id, rotulo, campo]) => {
              const valor = c?.[campo] ?? null;
              return <div key={id} className="flex min-h-9 flex-wrap items-center justify-between gap-x-3 border-b border-regua py-1 last:border-b-0">
                <dt>{rotulo}</dt>
                <dd className="m-0"><ValorDrill texto={valor === null ? "Não informado" : formatMoney(valor)} href={valor === null ? undefined : drillRestricao(state, id)} contexto={`${rotulo} em ${pa}`} /></dd>
              </div>;
            })}
          </dl>}
      </Painel>
    </div>
    <TabelaPorPa titulo="Evolução dos créditos por PA" id="creditos-pa-heading" linhas={linhasTabela(serie)} colunas={[
      { id: "apurado", rotulo: "Apurado", valor: (l) => l.credito.apurado, href: (l) => drillIndicador(state, "credito_apurado", l.pa) },
      { id: "apropriado", rotulo: "Apropriado", valor: (l) => l.credito.apropriado, href: (l) => drillIndicador(state, "credito_apropriado", l.pa) },
      { id: "percentual", rotulo: "% apropriação", valor: (l) => l.credito.percentualApropriacao, texto: (v) => percentualTexto(v),
        href: (l) => drillIndicador(state, "credito_apropriado", l.pa) },
      { id: "aApropriar", rotulo: "A apropriar", valor: (l) => l.credito.aApropriar, href: (l) => drillIndicador(state, "credito_a_apropriar", l.pa) },
      { id: "saldoCredor", rotulo: "Saldo credor", valor: (l) => l.credito.saldoCredor, href: (l) => drillIndicador(state, "credito_saldo", l.pa) },
    ]} />
  </>;
}
