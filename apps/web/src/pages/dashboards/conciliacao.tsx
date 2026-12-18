import type { ReactNode } from "react";
import { Ban } from "lucide-react";
import { DemoBadge } from "@/components/demo-mark";
import { EmptyState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/card";
import {
  conciliacaoDashPath, type ConciliacaoDash, type DashState, drillConciliacaoPa, drillIndicadorConciliacao, drillParceiro, drillSituacao,
  fetchConciliacaoDash, percentualTexto,
} from "@/lib/dashboards";
import { formatPa } from "@/lib/demo";
import { formatMoney, formatSignedMoney } from "@/lib/money";
import { grupoTexto, NAO_IDENTIFICADO, situacaoLabel } from "@/lib/relatorios";
import { Estado, Par, Secao, useKeyed } from "../reports/creditos";
import { BarrasLista, contagemBarra, ContextoDash, Painel } from "./comum";
import { ValorDrill } from "./drill";

const SITUACOES = ["conciliado", "divergente", "so_receita", "so_sap", "cobertura_pendente", "ambiguo", "nao_comparavel"] as const;
const COMPARAVEIS = ["conciliado", "divergente", "so_receita", "so_sap"] as const;

function Valores({ state, dados, lado }: { state: DashState; dados: NonNullable<ConciliacaoDash["valores"]>; lado: "entrada" | "saida" }) {
  const v = dados[lado];
  const ids = lado === "entrada" ? ["credito_apurado", "entrada_sap_cbs", "entrada_delta"] : ["debito_apurado", "saida_sap_cbs", "saida_delta"];
  const titulo = lado === "entrada" ? "Entradas (créditos)" : "Saídas (débitos)";
  const item = (rotulo: string, valor: string | null, id: string, assinado = false) => <Par rotulo={rotulo}>
    <ValorDrill texto={valor === null ? "Não informado" : assinado ? formatSignedMoney(valor) : formatMoney(valor)} href={valor === null ? undefined : drillIndicadorConciliacao(state, id)}
      contexto={`${rotulo}, ${titulo}`} />
  </Par>;
  return <Painel id={`valores-${lado}`} titulo={titulo} grupo="Receita, SAP e diferença SAP − Receita; entradas e saídas nunca somadas">
    <dl className="m-0 grid gap-1 text-[13px]">
      {item("Receita (apurado)", v.receita, ids[0])}
      {item("SAP", v.sap, ids[1])}
      {item("SAP − Receita", v.delta, ids[2], true)}
    </dl>
  </Painel>;
}

function Disponivel({ state, dados }: { state: DashState; dados: ConciliacaoDash }) {
  const c = dados.contagens!;
  const valores = dados.valores!;
  return <>
    <div className="grid gap-3 lg:grid-cols-2">
      <Painel id="conc-situacoes" titulo={`Documentos por situação em ${formatPa(state.pa)}`}
        grupo={`Conciliado: ${percentualTexto(dados.percentualConciliado)} de ${COMPARAVEIS.reduce((n, s) => n + c[s], 0)} documentos comparáveis`}>
        <BarrasLista titulo="Documentos por situação" colunaValor="Documentos"
          barras={SITUACOES.map((s) => contagemBarra(s, situacaoLabel(s), c[s], drillSituacao(state, s)))} />
        <p className="m-0 mt-2 text-xs text-muted-foreground">% conciliado = conciliado ÷ (conciliado + divergente + só Receita + só SAP), por quantidade de documentos. Pendente, ambíguo e não comparável ({dados.naoComparaveis} não comparáveis) ficam à parte.</p>
      </Painel>
      <div className="grid content-start gap-3">
        <Valores state={state} dados={valores} lado="entrada" />
        <Valores state={state} dados={valores} lado="saida" />
      </div>
    </div>
    <section aria-labelledby="conc-fornecedor" className="min-w-0 rounded-surface border border-regua bg-folha">
      <h3 id="conc-fornecedor" className="m-0 border-b border-regua px-gutter py-2.5 text-sm font-semibold">
        Entradas por fornecedor <span className="font-normal text-muted-foreground">({dados.porFornecedor.length} de {dados.porFornecedorTotal}; mais pendências primeiro)</span>
      </h3>
      <ul aria-label="Entradas por fornecedor" className="m-0 grid list-none gap-px bg-regua p-0">
        {dados.porFornecedor.map((f) => <li key={f.grupo} className="grid gap-1 bg-folha px-gutter py-2.5 text-[13px] md:grid-cols-[minmax(12rem,1fr)_repeat(4,minmax(6rem,auto))] md:items-center md:gap-4">
          <span>{f.grupo === NAO_IDENTIFICADO ? "Não identificado" : <code className="font-mono">{grupoTexto(f.grupo)}</code>}</span>
          <span className="tabular">{f.documentos} doc.</span>
          <span>Conciliado {percentualTexto(f.percentualConciliado)}</span>
          <span className="tabular">Divergente {f.contagens.divergente} · só Receita {f.contagens.so_receita} · só SAP {f.contagens.so_sap}</span>
          <span className="md:text-right">
            {f.grupo === NAO_IDENTIFICADO ? <span className="text-muted-foreground">Sem CNPJ para filtrar</span>
              : <ValorDrill texto={f.delta === null ? "Diferença não informada" : formatSignedMoney(f.delta)} href={drillParceiro(state, f.grupo)} contexto={grupoTexto(f.grupo)} />}
          </span>
        </li>)}
      </ul>
    </section>
  </>;
}

/** Aba E · Conciliação: só na demonstração (SAP sintético, com selo); fora dela, "Sem SAP" e nenhum número. */
export function Conciliacao({ state }: { state: DashState }) {
  const recurso = useKeyed(conciliacaoDashPath(state), (signal) => fetchConciliacaoDash(state, signal));
  const { data, error } = recurso;
  let body: ReactNode;
  if (error) body = <Estado error={error} title="Não foi possível carregar a conciliação" onRetry={recurso.retry} />;
  else if (!data) body = <LoadingState label="Carregando a conciliação" lines={5} className="border-t border-regua p-gutter" />;
  else if (!data.disponivel) body = <EmptyState embedded title={data.motivo === "SEM_DADOS_NO_PA" ? `Sem dados no PA ${formatPa(state.pa)}` : "Sem SAP"}>
    {data.motivo === "SEM_DADOS_NO_PA" ? "Não há lote da Receita neste PA; nenhuma contagem é exibida."
      : "Não há SAP neste ambiente ou PA: a conciliação Receita × SAP só existe na demonstração, com SAP sintético. Nenhum zero é inventado."}
  </EmptyState>;
  else body = <p className="m-0 border-t border-regua px-gutter py-2.5 text-[13px]">Conciliado: <span className="font-semibold tabular">{percentualTexto(data.percentualConciliado)}</span> dos documentos comparáveis em {formatPa(state.pa)}.</p>;
  const porPa = data?.porPa ?? [];
  return <>
    {data && <ContextoDash contexto={data.contexto} />}
    <Secao id="conciliacao-dash-heading" busy={recurso.loading}
      title={<span className="inline-flex flex-wrap items-center gap-2">Conciliação Receita × SAP {state.ambiente === "demo" ? <DemoBadge label="Demonstração · SAP sintético" />
        : <Badge tone="neutral"><Ban size={12} aria-hidden />Sem SAP</Badge>}</span>}
      description="Contagens dos mesmos documentos do relatório de conciliação; evidência de software, não aprovação fiscal.">
      {body}
    </Secao>
    {data?.disponivel && <Disponivel state={state} dados={data} />}
    {data?.disponivel && porPa.length > 0 && <section aria-labelledby="conc-pa" className="min-w-0 rounded-surface border border-regua bg-folha">
      <h3 id="conc-pa" className="m-0 border-b border-regua px-gutter py-2.5 text-sm font-semibold">% conciliado por PA</h3>
      <dl className="m-0 grid gap-px bg-regua sm:grid-cols-2 xl:grid-cols-3">
        {porPa.map((p) => <div key={p.pa} className="flex flex-wrap items-center justify-between gap-2 bg-folha px-gutter py-2 text-[13px]">
          <dt className="tabular">{formatPa(p.pa)}</dt>
          <dd className="m-0">{p.situacao === "sem_dados" ? <span className="text-muted-foreground">Sem dados no PA</span>
            : !p.disponivel ? <span className="text-muted-foreground">Sem SAP</span>
            : <ValorDrill texto={percentualTexto(p.percentualConciliado)} href={drillConciliacaoPa(state, p.pa)} contexto={`conciliação de ${formatPa(p.pa)}`} />}</dd>
        </div>)}
      </dl>
    </section>}
  </>;
}
