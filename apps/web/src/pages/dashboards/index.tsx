import { type ReactNode, useEffect } from "react";
import { FlaskConical, ShieldAlert } from "lucide-react";
import { DemoBadge } from "@/components/demo-mark";
import { PageHeader } from "@/components/page-header";
import { LoadingState, NoCompanyState } from "@/components/states";
import { Badge } from "@/components/ui/card";
import { Field, Select } from "@/components/ui/input";
import { useAuth } from "@/lib/auth";
import {
  ABA_LABEL, type Aba, ABAS, abaState, buildDashSearch, type DashState, escopoDashState, FORA_DO_ESCOPO, fetchSerie, JANELAS, parseDashSearch,
  relBase, seriePath,
} from "@/lib/dashboards";
import { formatPa } from "@/lib/demo";
import { semEmpresaLiberada } from "@/lib/permissions";
import { AMBIENTE_REL_LABEL, fetchAmbientes, fetchEscopos } from "@/lib/relatorios";
import { navigate, useSearch } from "@/lib/router";
import { useResource } from "@/lib/use-resource";
import { mergeScopeOptions } from "@/lib/url-state";
import { ApisSection } from "../reports/apis";
import { Segmented } from "../reports/credit-sections";
import { Estado, Secao, useKeyed } from "../reports/creditos";
import { Conciliacao } from "./conciliacao";
import { Creditos } from "./creditos";
import { Debitos } from "./debitos";
import { Fornecedores } from "./fornecedores";
import { VisaoGeral } from "./visao-geral";

const PATH = "/dashboards";
const ABA_HEADING = "aba-heading";

/** Série por PA (abas Visão geral, Créditos e Débitos): carregando, erro com protocolo e histórico pendente por bloco. */
function ComSerie({ state, children }: { state: DashState; children(serie: NonNullable<ReturnType<typeof useSerie>["data"]>): ReactNode }) {
  const recurso = useSerie(state);
  if (recurso.error) return <Secao id="serie-erro" title="Indicadores" description="Série por PA da janela."><Estado error={recurso.error} title="Não foi possível carregar os indicadores" onRetry={recurso.retry} /></Secao>;
  if (!recurso.data) return <LoadingState label="Carregando os indicadores" lines={6} className="rounded-surface border border-regua bg-folha p-gutter" />;
  return <>{children(recurso.data)}</>;
}
const useSerie = (state: DashState) => useKeyed(seriePath(state), (signal) => fetchSerie(state, signal));

function Filtros({ state, matrizes, pas, onGo }: { state: DashState; matrizes: string[]; pas: string[]; onGo(next: DashState): void }) {
  return <section aria-label="Filtros do dashboard" className="grid gap-3 rounded-surface border border-regua bg-folha px-gutter py-3 sm:grid-cols-3 lg:max-w-3xl">
    <Field label="Matriz (raiz do CNPJ)">
      {(props) => <Select {...props} name="raiz" value={state.raiz} className="font-mono" onChange={(event) => onGo(escopoDashState(state, { raiz: event.target.value }))}>
        {matrizes.map((value) => <option key={value} value={value}>{value}</option>)}
      </Select>}
    </Field>
    <Field label="Período de apuração (PA)">
      {(props) => <Select {...props} name="pa" value={state.pa} onChange={(event) => onGo(escopoDashState(state, { pa: event.target.value }))}>
        {pas.map((value) => <option key={value} value={value}>{formatPa(value)}</option>)}
      </Select>}
    </Field>
    <Field label="Janela">
      {(props) => <Select {...props} name="janela" value={String(state.janela)} onChange={(event) => onGo(escopoDashState(state, { janela: event.target.value === "12" ? 12 : 6 }))}>
        {JANELAS.map((j) => <option key={j} value={j}>{j} meses até o PA</option>)}
      </Select>}
    </Field>
  </section>;
}

/**
 * SPEC 05M · /dashboards. Filtros globais e aba na URL (Voltar restaura); cada aba pede só a sua rota. Todo número vem
 * do servidor; cada indicador abre /relatorios filtrado pelo mesmo indicador.
 */
export default function DashboardsPage() {
  const auth = useAuth();
  const search = useSearch();
  const { state, canonical } = parseDashSearch(search);
  const go = (next: DashState, replace = false) => navigate(`${PATH}${buildDashSearch(next)}`, replace);
  useEffect(() => { if (canonical !== search) navigate(`${PATH}${canonical}`, true); }, [canonical, search]);

  const demo = state.ambiente === "demo";
  const params = new URLSearchParams(search);
  const escopoNaUrl = params.has("raiz") || params.has("pa");
  const ambientes = useResource((signal) => fetchAmbientes(signal), []);
  const escopos = useResource((signal) => fetchEscopos(state.ambiente, signal), [state.ambiente]);
  const existe = escopos.data?.matrizes.some((m) => m.baseCnpj === state.raiz && m.pas.includes(state.pa));
  const inicial = escopos.data && !existe && (!demo || !escopoNaUrl)
    ? escopos.data.matrizes.find((m) => m.baseCnpj === state.raiz && m.pas.length) ?? escopos.data.matrizes.find((m) => m.pas.length)
    : undefined;
  useEffect(() => {
    if (inicial) go(escopoDashState(state, { raiz: inicial.baseCnpj, pa: inicial.pas[inicial.pas.length - 1] }), true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inicial?.baseCnpj, inicial?.pas.join(",")]);
  const pronto = (demo && escopoNaUrl) || Boolean(escopos.error) || (escopos.data !== undefined && !inicial);

  const opcoes = ambientes.data?.ambientes ?? [];
  const mostrarSeletor = opcoes.length > 1 || (opcoes.length === 1 && opcoes[0].environment !== state.ambiente);
  const matrizes = mergeScopeOptions((escopos.data?.matrizes ?? []).map((m) => m.baseCnpj), [state.raiz]);
  const pas = mergeScopeOptions(escopos.data?.matrizes.find((m) => m.baseCnpj === state.raiz)?.pas ?? [], [state.pa]).sort().reverse();
  const semEmpresa = auth.session.status === "authenticated" && semEmpresaLiberada(auth.session.user);
  const aba = (next: Aba) => abaState(state, next);

  let conteudo: ReactNode;
  if (!pronto) conteudo = <LoadingState label="Carregando os escopos" lines={4} />;
  else if (state.aba === "visao") conteudo = <ComSerie state={state}>{(serie) => <VisaoGeral state={state} serie={serie} />}</ComSerie>;
  else if (state.aba === "creditos") conteudo = <ComSerie state={state}>{(serie) => <Creditos state={state} serie={serie} />}</ComSerie>;
  else if (state.aba === "debitos") conteudo = <ComSerie state={state}>{(serie) => <Debitos state={state} serie={serie} />}</ComSerie>;
  else if (state.aba === "fornecedores") conteudo = <Fornecedores state={state} onGo={(next) => go(next)} />;
  else if (state.aba === "conciliacao") conteudo = <Conciliacao state={state} />;
  else conteudo = <ApisSection state={relBase(state)} escopos={escopos.data} onGo={(next) => go(escopoDashState(state, { raiz: next.raiz }))} />;

  return <>
    <PageHeader title="Dashboards"
      badges={demo ? <DemoBadge label="Cenário sintético" />
        : <Badge tone={state.ambiente === "producao" ? "warning" : "info"}>{state.ambiente === "producao" ? <ShieldAlert size={12} aria-hidden /> : <FlaskConical size={12} aria-hidden />}Receita Federal · {AMBIENTE_REL_LABEL[state.ambiente]}</Badge>}
      description="Séries por PA, comparação com o mês anterior, fornecedores, conciliação e integrações, calculados pela aplicação (evidência de software, não aprovação fiscal). Cada número abre os documentos em Relatórios." />
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      {semEmpresa && <NoCompanyState>A demonstração com dados sintéticos continua disponível; empresas cadastradas e ambientes da Receita só aparecem com acesso liberado.</NoCompanyState>}
      {mostrarSeletor && <Segmented label="Ambiente" items={opcoes.map((opcao) => {
        const next = escopoDashState(state, { ambiente: opcao.environment });
        return { key: opcao.environment, href: `${PATH}${buildDashSearch(next)}`, current: state.ambiente === opcao.environment, onGo: () => go(next),
          text: <>{opcao.rotulo}<span className="text-xs font-normal">· {opcao.fonte}</span></> };
      })} />}
      <Filtros state={state} matrizes={matrizes} pas={pas} onGo={(next) => go(next)} />
      <label className="grid gap-1 text-[13px] font-medium md:hidden">Aba
        <Select value={state.aba} onChange={(event) => go(aba(event.target.value as Aba))}>
          {ABAS.map((key) => <option key={key} value={key}>{ABA_LABEL[key]}</option>)}
        </Select>
      </label>
      <Segmented label="Abas do dashboard" className="hidden md:block" items={ABAS.map((key) => ({
        key, href: `${PATH}${buildDashSearch(aba(key))}`, current: state.aba === key, onGo: () => go(aba(key)), text: ABA_LABEL[key] }))} />
      <h2 id={ABA_HEADING} className="sr-only">{ABA_LABEL[state.aba]}</h2>
      {conteudo}
      <section aria-labelledby="fora-heading" className="rounded-surface border border-regua bg-folha px-gutter py-3">
        <h2 id="fora-heading" className="m-0 text-sm font-semibold">Fora deste dashboard</h2>
        <ul className="m-0 mt-1 grid list-disc gap-0.5 pl-5 text-[13px] text-muted-foreground">
          {FORA_DO_ESCOPO.map((item) => <li key={item}>{item}</li>)}
        </ul>
      </section>
    </div>
  </>;
}
