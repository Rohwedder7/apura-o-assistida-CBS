import type { ReactNode } from "react";
import { EmptyState, LoadingState } from "@/components/states";
import { Alert } from "@/components/ui/card";
import { Select } from "@/components/ui/input";
import {
  BASE_LABEL, BASES, buildDashSearch, type DashState, drillFaixa, drillGrupo, fetchFornecedoresDash, type FornecedoresDash, fornecedoresDashPath,
  percentualTexto, TOPS,
} from "@/lib/dashboards";
import { formatPa } from "@/lib/demo";
import { formatMoney } from "@/lib/money";
import { faixaTexto, grupoTexto, IDENTIFICACAO_TEXTO, NAO_IDENTIFICADO } from "@/lib/relatorios";
import { cn } from "@/lib/utils";
import { Segmented } from "../reports/credit-sections";
import { DivergenteBadge, Estado, Par, Secao, useKeyed } from "../reports/creditos";
import { BarrasLista, ContextoDash, LinhaPainel, Painel } from "./comum";
import { ValorDrill } from "./drill";

const PATH = "/dashboards";
const texto = (valor: string | null) => (valor === null ? "Não informado" : formatMoney(valor));
const STICKY = "sticky left-0 z-[1] border-r border-regua";

function Controles({ state, onGo }: { state: DashState; onGo(next: DashState): void }) {
  const base = (b: DashState["base"]) => ({ ...state, base: b, grupo: undefined });
  const top = (t: DashState["top"]) => ({ ...state, top: t });
  return <div className="grid gap-2 rounded-surface border border-regua bg-folha px-gutter py-2.5 md:flex md:flex-wrap md:items-center md:gap-4">
    <label className="grid gap-1 text-[13px] font-medium md:hidden">Base
      <Select value={state.base} onChange={(event) => onGo(base(event.target.value as DashState["base"]))}>
        {BASES.map((b) => <option key={b} value={b}>{BASE_LABEL[b]}</option>)}
      </Select>
    </label>
    <label className="grid gap-1 text-[13px] font-medium md:hidden">Ranking
      <Select value={String(state.top)} onChange={(event) => onGo(top(event.target.value === "20" ? 20 : 10))}>
        {TOPS.map((t) => <option key={t} value={t}>Top {t}</option>)}
      </Select>
    </label>
    <Segmented label="Base do ranking" className="hidden md:block" items={BASES.map((b) => ({
      key: b, href: `${PATH}${buildDashSearch(base(b))}`, current: state.base === b, onGo: () => onGo(base(b)), text: BASE_LABEL[b] }))} />
    <Segmented label="Tamanho do ranking" className="hidden md:block" items={TOPS.map((t) => ({
      key: String(t), href: `${PATH}${buildDashSearch(top(t))}`, current: state.top === t, onGo: () => onGo(top(t)), text: `Top ${t}` }))} />
  </div>;
}

function Grupo({ grupo }: { grupo: string }) {
  return grupo === NAO_IDENTIFICADO ? <span className="font-medium">Não identificado</span>
    : <code data-ident className="font-mono text-[13px] whitespace-nowrap">{grupoTexto(grupo)}</code>;
}

function Ranking({ state, dados }: { state: DashState; dados: FornecedoresDash }) {
  const base = BASE_LABEL[dados.base].toLowerCase();
  return <Painel id="ranking-heading" titulo={`Ranking por ${base} · top ${dados.top}`} grupo={`${formatPa(state.pa)}; participação sobre o total da base`}>
    {dados.top === 10 && dados.ranking.length > 0 && <div className="mb-3">
      <BarrasLista lista={false} titulo={`Top ${dados.top} fornecedores por ${base}`} barras={dados.ranking.map((r) => ({
        id: r.grupo, rotulo: grupoTexto(r.grupo), valor: r.valor, href: drillGrupo(state, r.grupo) }))} />
    </div>}
    <ol aria-label="Ranking de fornecedores" className="m-0 grid list-none gap-px border-y border-regua bg-regua p-0 md:hidden">
      {dados.ranking.map((r, i) => <li key={r.grupo} className="grid gap-1 bg-folha py-2.5 text-[13px]">
        <span className="flex flex-wrap items-center gap-1.5"><span className="tabular text-muted-foreground">{i + 1}.</span><Grupo grupo={r.grupo} /><DivergenteBadge quantidade={r.divergentes} /></span>
        <dl className="m-0 grid gap-1">
          <Par rotulo="Valor"><ValorDrill texto={formatMoney(r.valor)} href={drillGrupo(state, r.grupo)} contexto={grupoTexto(r.grupo)} /></Par>
          <Par rotulo="Participação">{percentualTexto(r.participacao)}</Par>
          <Par rotulo="Documentos">{r.documentos}</Par>
        </dl>
      </li>)}
      <li className="grid gap-1 bg-folha-2 py-2.5 text-[13px]"><dl className="m-0 grid gap-1">
        <Par rotulo={`Outros (${dados.outros.grupos} ${dados.outros.grupos === 1 ? "grupo" : "grupos"})`}>{texto(dados.outros.valor)}</Par>
        <Par rotulo="Total da base">{texto(dados.total)}</Par>
      </dl></li>
    </ol>
    <div role="region" aria-labelledby="ranking-heading" tabIndex={0} className="hidden max-h-[32rem] overflow-auto border-t border-regua md:block">
      <table className="w-full border-separate border-spacing-0 text-[13px]">
        <caption className="sr-only">Ranking de fornecedores com participação, outros e total</caption>
        <thead className="sticky top-0 z-[2]"><tr>
          <th scope="col" className="border-b border-regua bg-folha-2 px-2 py-2 text-right font-medium text-muted-foreground">#</th>
          <th scope="col" className={cn("z-[3] border-b bg-folha-2 px-2 py-2 text-left font-medium text-muted-foreground", STICKY)}>Fornecedor (CNPJ)</th>
          <th scope="col" className="border-b border-regua bg-folha-2 px-2 py-2 text-right font-medium text-muted-foreground">Valor</th>
          <th scope="col" className="border-b border-regua bg-folha-2 px-2 py-2 text-right font-medium text-muted-foreground">Participação</th>
          <th scope="col" className="border-b border-regua bg-folha-2 px-2 py-2 text-right font-medium text-muted-foreground">Documentos</th>
        </tr></thead>
        <tbody>{dados.ranking.map((r, i) => <tr key={r.grupo} className="group">
          <td className="border-b border-regua px-2 py-1.5 text-right tabular group-hover:bg-mesa">{i + 1}</td>
          <th scope="row" className={cn("border-b bg-folha px-2 py-1.5 text-left font-normal group-hover:bg-mesa", STICKY)}>
            <span className="flex flex-wrap items-center gap-1.5"><Grupo grupo={r.grupo} /><DivergenteBadge quantidade={r.divergentes} /></span>
          </th>
          <td className="border-b border-regua px-2 py-1.5 text-right group-hover:bg-mesa"><ValorDrill texto={formatMoney(r.valor)} href={drillGrupo(state, r.grupo)} contexto={grupoTexto(r.grupo)} /></td>
          <td className="border-b border-regua px-2 py-1.5 text-right tabular group-hover:bg-mesa">{percentualTexto(r.participacao)}</td>
          <td className="border-b border-regua px-2 py-1.5 text-right tabular group-hover:bg-mesa">{r.documentos}</td>
        </tr>)}</tbody>
        <tfoot className="sticky bottom-0 z-[2]">
          <tr>
            <td className="border-t border-regua-forte bg-folha-2 px-2 py-1.5" />
            <th scope="row" className={cn("border-t border-regua-forte bg-folha-2 px-2 py-1.5 text-left font-medium", STICKY)}>Outros ({dados.outros.grupos} {dados.outros.grupos === 1 ? "grupo" : "grupos"})</th>
            <td className="border-t border-regua-forte bg-folha-2 px-2 py-1.5 text-right tabular">{texto(dados.outros.valor)}</td>
            <td className="border-t border-regua-forte bg-folha-2 px-2 py-1.5" colSpan={2} />
          </tr>
          <tr>
            <td className="bg-folha-2 px-2 py-1.5" />
            <th scope="row" className={cn("bg-folha-2 px-2 py-1.5 text-left font-semibold", STICKY)}>Total da base</th>
            <td className="bg-folha-2 px-2 py-1.5 text-right font-semibold tabular">{texto(dados.total)}</td>
            <td className="bg-folha-2 px-2 py-1.5" colSpan={2} />
          </tr>
        </tfoot>
      </table>
    </div>
    <h4 className="m-0 mt-3 text-[13px] font-semibold">Concentração (Σ dos N maiores ÷ total da base)</h4>
    <dl className="m-0 mt-1 grid max-w-xl gap-1 text-[13px] sm:grid-cols-3 sm:gap-x-6">
      <Par rotulo="5 maiores">{percentualTexto(dados.concentracao.top5)}</Par>
      <Par rotulo="10 maiores">{percentualTexto(dados.concentracao.top10)}</Par>
      <Par rotulo="20 maiores">{percentualTexto(dados.concentracao.top20)}</Par>
    </dl>
  </Painel>;
}

/** Matriz fornecedor × PA (comparativo mensal) ou aging por faixa: tabela com fornecedor fixo; um cartão por fornecedor em 390. */
function Matriz({ id, titulo, colunas, linhas, celula }: {
  id: string; titulo: string; colunas: { id: string; rotulo: string }[];
  linhas: { grupo: string; valores: Record<string, string | null> }[];
  celula(grupo: string, coluna: string, valor: string | null): ReactNode;
}) {
  return <section aria-labelledby={id} className="min-w-0 rounded-surface border border-regua bg-folha">
    <h3 id={id} className="m-0 border-b border-regua px-gutter py-2.5 text-sm font-semibold">{titulo}</h3>
    <ul aria-label={titulo} className="m-0 grid list-none gap-px bg-regua p-0 md:hidden">
      {linhas.map((linha) => <li key={linha.grupo} className="grid gap-1.5 bg-folha px-gutter py-3">
        <h4 className="m-0 text-sm"><Grupo grupo={linha.grupo} /></h4>
        <dl className="m-0 grid gap-1 text-[13px]">{colunas.map((coluna) => <div key={coluna.id} className="flex flex-wrap items-center justify-between gap-x-3">
          <dt className="text-muted-foreground">{coluna.rotulo}</dt><dd className="m-0 text-right">{celula(linha.grupo, coluna.id, linha.valores[coluna.id] ?? null)}</dd>
        </div>)}</dl>
      </li>)}
    </ul>
    <div role="region" aria-labelledby={id} tabIndex={0} className="hidden max-h-[32rem] overflow-auto md:block">
      <table className="w-full border-separate border-spacing-0 text-[13px]">
        <caption className="sr-only">{titulo}</caption>
        <thead className="sticky top-0 z-[2]"><tr>
          <th scope="col" className={cn("z-[3] border-b bg-folha-2 py-2 pr-2 pl-gutter text-left font-medium text-muted-foreground", STICKY)}>Fornecedor (CNPJ)</th>
          {colunas.map((coluna) => <th key={coluna.id} scope="col" className="border-b border-regua bg-folha-2 px-2 py-2 text-right font-medium whitespace-nowrap text-muted-foreground">{coluna.rotulo}</th>)}
        </tr></thead>
        <tbody>{linhas.map((linha) => <tr key={linha.grupo} className="group">
          <th scope="row" className={cn("border-b bg-folha py-1.5 pr-2 pl-gutter text-left font-normal group-hover:bg-mesa", STICKY)}><Grupo grupo={linha.grupo} /></th>
          {colunas.map((coluna) => <td key={coluna.id} className="border-b border-regua px-2 py-1.5 text-right group-hover:bg-mesa">{celula(linha.grupo, coluna.id, linha.valores[coluna.id] ?? null)}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}

function Escolhido({ state, dados, onGo }: { state: DashState; dados: FornecedoresDash; onGo(next: DashState): void }) {
  const opcoes = dados.ranking.map((r) => r.grupo);
  const atual = state.grupo;
  const campo = dados.base === "saldo_credor" ? "saldoCredor" : "aApropriar";
  return <Painel id="escolhido-heading" titulo="Evolução do fornecedor escolhido" grupo={BASE_LABEL[dados.base]}>
    <label className="grid max-w-sm gap-1 text-[13px] font-medium">Fornecedor
      <Select value={atual ?? ""} className="font-mono" onChange={(event) => onGo({ ...state, grupo: event.target.value || undefined })}>
        <option value="">Escolha um fornecedor do ranking</option>
        {atual && !opcoes.includes(atual) && <option value={atual}>{grupoTexto(atual)}</option>}
        {opcoes.map((grupo) => <option key={grupo} value={grupo}>{grupoTexto(grupo)}</option>)}
      </Select>
    </label>
    {dados.evolucaoGrupo && <div className="mt-3">
      <LinhaPainel id="escolhido-linha" titulo={`${BASE_LABEL[dados.base]} · ${grupoTexto(dados.evolucaoGrupo.grupo)}`} grupo="Por PA, mesmo corte" pa={state.pa}
        pontos={dados.evolucaoGrupo.pas.map((p) => ({ pa: p.pa, valor: p[campo], semDados: p.situacao === "sem_dados" }))}
        href={drillGrupo(state, dados.evolucaoGrupo.grupo)} />
    </div>}
  </Painel>;
}

/** Aba C · Fornecedores: ranking (top 10 em barras; top 20 só tabela), concentração, evolução do escolhido, matriz e aging. */
export function Fornecedores({ state, onGo }: { state: DashState; onGo(next: DashState): void }) {
  const recurso = useKeyed(fornecedoresDashPath(state), (signal) => fetchFornecedoresDash(state, signal));
  const { data, error } = recurso;
  let body: ReactNode;
  if (error) body = <Estado error={error} title="Não foi possível carregar os fornecedores" onRetry={recurso.retry} />;
  else if (!data) body = <LoadingState label="Carregando os fornecedores" lines={5} className="border-t border-regua p-gutter" />;
  else if (data.total === null) body = <EmptyState embedded title={`Sem crédito com ${BASE_LABEL[data.base].toLowerCase()} em ${formatPa(state.pa)}`}>Nenhum total é exibido; ausência não vira zero.</EmptyState>;
  else body = null;
  const aviso = data ? IDENTIFICACAO_TEXTO[data.identificacao.recolhimentos] : null;
  return <>
    {data && <ContextoDash contexto={data.contexto} />}
    <Controles state={state} onGo={onGo} />
    {aviso && <Alert tone="info">{aviso}</Alert>}
    {body !== null ? <Secao id="fornecedores-dash-heading" busy={recurso.loading} title="Fornecedores" description="Créditos por fornecedor identificado (recolhimento, SAP ou chave).">{body}</Secao>
      : data && <>
        <Ranking state={state} dados={data} />
        <Escolhido state={state} dados={data} onGo={onGo} />
        <Matriz id="matriz-heading" titulo={`Comparativo por PA · ${BASE_LABEL[data.base]}`} linhas={data.matriz.linhas}
          colunas={data.matriz.pas.map((pa) => ({ id: pa, rotulo: formatPa(pa) }))}
          celula={(grupo, pa, valor) => data.contexto.cortes[pa] === null ? <span className="text-muted-foreground">Sem dados no PA</span>
            : <ValorDrill texto={texto(valor)} href={valor === null ? undefined : drillGrupo(state, grupo, pa)} contexto={`${grupoTexto(grupo)} em ${formatPa(pa)}`} />} />
        <Matriz id="aging-heading" titulo={`Idade por emissão · ${BASE_LABEL[data.base]} em ${formatPa(state.pa)}`} linhas={data.aging.linhas.map((l) => ({ grupo: l.grupo, valores: { ...l.valores, SEM_IDADE: l.semIdade } }))}
          colunas={[...data.aging.faixas.map((f) => ({ id: f.id, rotulo: faixaTexto(f.id) })), { id: "SEM_IDADE", rotulo: "Sem idade" }]}
          celula={(grupo, faixa, valor) => valor === null ? <span className="text-muted-foreground">—<span className="sr-only">sem documentos</span></span>
            : <ValorDrill texto={formatMoney(valor)} href={drillFaixa(state, grupo, faixa)} contexto={`${grupoTexto(grupo)}, ${faixaTexto(faixa)}`} />} />
      </>}
  </>;
}
