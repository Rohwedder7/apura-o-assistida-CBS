import { type FormEvent, type ReactNode, useEffect, useId, useState } from "react";
import { Check, CircleDot, CircleHelp, Clock, FlaskConical, ShieldAlert, X } from "lucide-react";
import { z } from "zod";
import { ConfirmRootDialog } from "@/components/confirm-root-dialog";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState, NoCompanyState } from "@/components/states";
import { useAuth } from "@/lib/auth";
import { semEmpresaLiberada } from "@/lib/permissions";
import { Button } from "@/components/ui/button";
import { Alert, Badge, type BadgeTone, Panel } from "@/components/ui/card";
import { Field, Label, Select } from "@/components/ui/input";
import { api, ApiError, type Company, companySchema } from "@/lib/api";
import { formatCnpj } from "@/lib/format";
import {
  type AmbienteReal, ambienteReal, classifyQuery, cofreLabel, type Consulta, createQuery, feedLabel, fetchCredential, fetchStatus, isActive, isNumericRoot,
  isVersionConflict, listQueriesFor, newKey, queriesFor, situacaoLabel, type Phase, POLL_MS, REAL_FEED_LABEL, REAL_FEEDS, type RealFeed, refusal, type RfbStatus, rootOf, staleRefresh, trouxeRegistros,
} from "@/lib/receita";
import { toggleLabel } from "@/lib/receita-auditoria";
import { Link } from "@/lib/router";
import { type Resource, useResource } from "@/lib/use-resource";
import { AuditTrail } from "./auditoria";
import { HistoricoPanel } from "./historico";

const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });
const PHASE_TONE: Record<Phase, BadgeTone> = { andamento: "info", sucesso: "success", falha: "danger", incerta: "warning", aguardando: "warning" };
const PHASE_ICON = { andamento: CircleDot, sucesso: Check, falha: X, incerta: CircleHelp, aguardando: Clock } as const;
const asApiError = (failure: unknown) => failure instanceof ApiError ? failure : new ApiError(0, "Falha inesperada. Tente novamente.");

export default function ReceitaProducaoPage() {
  const auth = useAuth();
  const semEmpresa = auth.session.status === "authenticated" && semEmpresaLiberada(auth.session.user);
  const status = useResource((signal) => fetchStatus(signal), []);
  const companies = useResource((signal) => api("GET", "/companies", z.array(companySchema), undefined, signal), []);
  const [companyId, setCompanyId] = useState<string>();
  const selectId = useId();
  const company = companies.data?.find((item) => item.id === companyId) ?? companies.data?.[0];
  // SPEC 06E: o selo e os textos vêm do ambiente informado pelo servidor; sem resposta, nada de "produção".
  const ambiente = ambienteReal(status.data?.ambiente);
  const AmbienteIcon = status.data?.ambiente === "producao" ? ShieldAlert : FlaskConical;

  return <>
    <PageHeader title="Receita Federal"
      badges={status.data && <Badge tone={ambiente.tom}><AmbienteIcon size={12} aria-hidden />{ambiente.selo}</Badge>}
      description={`Consultas à Receita Federal no ambiente ativo da instalação, sempre disparadas por você e confirmadas pela raiz do CNPJ. ${status.data ? ambiente.descricao : ""} O worker envia; esta tela só registra e acompanha.`} />
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <ModeStatus resource={status} />
      {companies.loading && !companies.data && <LoadingState label="Carregando empresas" />}
      {companies.error && <ErrorState error={companies.error} onRetry={companies.retry} />}
      {/* SPEC 06A: a lista já vem filtrada pelos vínculos; sem nenhum vínculo, a explicação é a falta de acesso. */}
      {companies.data && companies.data.length === 0 && semEmpresa && <NoCompanyState
        action={<Link to="/configuracoes/empresas" className="text-sm font-medium text-brand underline underline-offset-4">Ver empresas</Link>}>
        As consultas à Receita só ficam disponíveis para as empresas liberadas a você. Ao cadastrar uma empresa, quem cadastra recebe o acesso de Operação.
      </NoCompanyState>}
      {companies.data && companies.data.length === 0 && !semEmpresa && <EmptyState title="Nenhuma empresa cadastrada"
        action={<Link to="/configuracoes/empresas" className="text-sm font-medium text-brand underline underline-offset-4">Cadastrar empresa</Link>}>
        Cadastre a empresa e a credencial da Receita antes de consultar.
      </EmptyState>}
      {company && <div className="grid gap-1.5 sm:max-w-md">
        <Label htmlFor={selectId}>Empresa</Label>
        <Select id={selectId} value={company.id} onChange={(event) => setCompanyId(event.target.value)}>
          {companies.data!.map((item) => <option key={item.id} value={item.id}>{item.legalName} · {formatCnpj(item.cnpj)}</option>)}
        </Select>
      </div>}
      {company && status.data && <CompanyArea key={company.id} company={company} modoReal={status.data.modoReal} ambiente={status.data.ambiente}
        versao={status.data.versaoConfiguracao} aberturas={status.data.aberturasPorDia} hostConfigurado={status.data.downloadHostConfigurado}
        onStale={staleRefresh(status.retry)} />}
    </div>
  </>;
}

function ModeStatus({ resource }: { resource: Resource<RfbStatus> }) {
  if (resource.loading && !resource.data) return <LoadingState label="Consultando o modo real" lines={2} />;
  if (resource.error) return <ErrorState title="Não foi possível consultar o modo real" error={resource.error} onRetry={resource.retry} />;
  const data = resource.data;
  if (!data) return null;
  return <Panel title="Situação da instalação" headingId="situacao-heading">
    <dl className="m-0 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-5">
      <Item term="Modo real">{data.modoReal ? <Badge tone="info">Ligado</Badge> : <Badge tone="neutral">Desligado</Badge>}</Item>
      <Item term="Ambiente da Receita">{ambienteReal(data.ambiente).nome}</Item>
      <Item term="Cofre">{data.cofre === "OK" ? <Badge tone="success"><Check size={12} aria-hidden />{cofreLabel.OK}</Badge>
        : <Badge tone="warning"><X size={12} aria-hidden />{cofreLabel[data.cofre]}</Badge>}</Item>
      <Item term="Limites"><span className="tabular">{data.aberturasPorDia} aberturas por dia e fonte · {data.tokensPorHora} tokens por hora</span></Item>
      <Item term="Host do arquivo">{data.downloadHostConfigurado ? "Confirmado na configuração" : "Não confirmado (nada é baixado)"}</Item>
    </dl>
    {!data.modoReal && <Alert tone="info" className="mt-4">Modo real desligado nesta instalação: nada pode ser enviado à Receita. O roteiro para ligar está em docs/CONEXAO-RFB.md.</Alert>}
    {data.modoReal && data.cofre !== "OK" && <Alert tone="warning" className="mt-4">Cofre {cofreLabel[data.cofre].toLowerCase()}: o worker não consegue ler a credencial. As consultas ficam na fila até o cofre voltar.</Alert>}
  </Panel>;
}

type Frozen = { versao: number; ambiente: AmbienteReal; feed: RealFeed };

function CompanyArea({ company, modoReal, ambiente, versao, aberturas, hostConfigurado, onStale }: {
  company: Company; modoReal: boolean; ambiente: AmbienteReal | null; versao: number | null; aberturas: number; hostConfigurado: boolean;
  onStale(): void;
}) {
  const info = ambienteReal(ambiente);
  // SPEC 06F-2: a credencial é a do ambiente ativo; sem ambiente válido nada é lido nem enviado.
  const credential = useResource((signal) => fetchCredential(company.id, ambiente!, signal), [company.id, ambiente], ambiente !== null);
  const [frozen, setFrozen] = useState<Frozen>();
  // SPEC 06F-2: o servidor lista só o ambiente ativo. A troca de ambiente relê, e a página pedida no ambiente anterior é
  // descartada já no render (queriesFor), sem remontar a área: nada de consultas de QAS rotuladas como Produção.
  const queries = useResource((signal) => listQueriesFor(company.id, ambiente!, signal), [company.id, ambiente], ambiente !== null);
  const page = queriesFor(queries.data, ambiente);
  const [feed, setFeed] = useState<RealFeed>("DEBITOS");
  const [dialog, setDialog] = useState(false);
  const [key, setKey] = useState(newKey);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<ApiError>();
  const [created, setCreated] = useState<string>();
  const root = rootOf(company.cnpj);
  const numeric = isNumericRoot(root);
  const hasCredential = credential.data?.situacao === "ATIVA";
  const items = page?.itens ?? [];
  const active = isActive(items);
  const { retry } = queries;

  // Polling local de 15 s só enquanto houver consulta em andamento e a página estiver aberta (reagenda a cada carga).
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(retry, POLL_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, page]);

  function review(event: FormEvent) {
    event.preventDefault();
    // Congela ambiente, versão e fonte ao abrir: se a configuração mudar, o servidor recusa (409) e é preciso reabrir.
    if (ambiente === null || versao === null) return;
    setFrozen({ versao, ambiente, feed });
    setKey(newKey()); setDialogError(undefined); setCreated(undefined); setDialog(true);
  }

  async function confirm(typed: string) {
    if (!frozen) return;
    setBusy(true); setDialogError(undefined);
    try {
      const result = await createQuery(company.id, frozen.feed, typed, frozen.versao, key);
      setCreated(result.reused ? "Esta confirmação já tinha sido registrada; nada novo foi enviado." : `Consulta de ${REAL_FEED_LABEL[frozen.feed].toLowerCase()} registrada. O worker vai enviá-la à Receita.`);
      setDialog(false);
      retry();
    } catch (failure) {
      const error = asApiError(failure);
      setDialogError(error);
      if (isVersionConflict(error)) onStale(); // relê o /status; nada é reenviado sozinho
    } finally { setBusy(false); }
  }

  const frozenInfo = ambienteReal(frozen?.ambiente);
  const blocked = !modoReal ? "O modo real está desligado." : versao === null ? "A configuração da Receita não pôde ser lida." : !numeric ? "A Receita só aceita raiz numérica de 8 dígitos."
    : credential.data && !hasCredential ? "Esta empresa não tem credencial ativa." : undefined;

  return <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-start">
    <Panel title="Nova consulta" headingId="nova-consulta-heading" description={`${company.legalName} · raiz ${root}`}>
      {credential.error && <ErrorState embedded className="-m-gutter mb-4" error={credential.error} onRetry={credential.retry} />}
      <form noValidate onSubmit={review} className="grid gap-4">
        <div className="grid gap-1.5">
          <p className="m-0 text-sm font-medium">Ambiente</p>
          <p className="m-0 text-sm text-muted-foreground">{info.nome} · definido em Conexão com a Receita</p>
        </div>
        <Field label="Fonte" hint={`Até ${aberturas} aberturas por dia para cada fonte desta credencial.`}>
          {(props) => <Select {...props} value={feed} onChange={(event) => setFeed(event.target.value as RealFeed)}>
            {REAL_FEEDS.map((item) => <option key={item} value={item}>{REAL_FEED_LABEL[item]}</option>)}
          </Select>}
        </Field>
        <div className="grid gap-2">
          <Button type="submit" disabled={Boolean(blocked) || credential.loading}>Revisar e confirmar</Button>
          {blocked && <p className="m-0 text-[13px] text-muted-foreground">{blocked}{" "}
            {credential.data && !hasCredential && <Link to={`/configuracoes/chaves?empresa=${company.id}`} className="font-medium text-brand underline underline-offset-4">Cadastrar credencial</Link>}</p>}
        </div>
      </form>
      {created && <Alert tone="success" className="mt-4">{created}</Alert>}
    </Panel>
    <Panel title="Consultas desta empresa" headingId="consultas-heading"
      description={active ? `Atualiza a cada ${POLL_MS / 1000} s enquanto houver consulta em andamento e esta página estiver aberta.` : "Sem consulta em andamento."}
      actions={<Button variant="outline" size="sm" onClick={retry} disabled={queries.loading}>{queries.loading ? "Atualizando…" : "Atualizar"}</Button>}>
      {queries.loading && !page && <LoadingState label="Carregando consultas" />}
      {queries.error && <ErrorState embedded className="-m-gutter" error={queries.error} onRetry={retry} />}
      {page && items.length === 0 && <EmptyState embedded className="-m-gutter" title={`Nenhuma consulta em ${info.nome} para esta empresa`}>
        Escolha a fonte e selecione Revisar e confirmar.
      </EmptyState>}
      {items.length > 0 && <ul className="m-0 grid list-none gap-0 p-0">
        {items.map((item, index) => <QueryItem key={item.jobId} item={item} companyId={company.id} ambiente={ambiente} root={root} hostConfigurado={hostConfigurado} first={index === 0} />)}
      </ul>}
    </Panel>
    {/* SPEC 02H: histórico tipado da mesma matriz (só ADMIN); não contata a Receita. */}
    <HistoricoPanel raiz={root} empresa={company.legalName} ativo={ambiente} />
    {frozen && <ConfirmRootDialog open={dialog} title={`Abrir consulta na Receita · ${frozenInfo.nome}`} root={root}
      confirmLabel={`Abrir consulta de ${REAL_FEED_LABEL[frozen.feed].toLowerCase()}`} busy={busy} blocked={isVersionConflict(dialogError)}
      onClose={() => setDialog(false)} onConfirm={(typed) => void confirm(typed)}
      error={dialogError && <Failure error={dialogError} />}>
      <dl className="m-0 grid gap-2 text-sm">
        <Item term="Empresa">{company.legalName} · {formatCnpj(company.cnpj)}</Item>
        <Item term="Ambiente">{frozenInfo.nome} · versão <span className="tabular">{frozen.versao}</span> da configuração</Item>
        <Item term="Fonte">{REAL_FEED_LABEL[frozen.feed]}</Item>
        <Item term="Cota">Usa 1 das {aberturas} aberturas do dia desta fonte. Não é repetida automaticamente se o resultado for incerto.</Item>
        <Item term="Prazo">A confirmação vale 15 minutos; se o worker não começar nesse prazo, nada é enviado.</Item>
      </dl>
    </ConfirmRootDialog>}
  </div>;
}

function QueryItem({ item, companyId, ambiente, root, hostConfigurado, first }: {
  item: Consulta; companyId: string; ambiente: AmbienteReal | null; root: string; hostConfigurado: boolean; first: boolean;
}) {
  const state = classifyQuery(item, ambiente);
  const Icon = PHASE_ICON[state.phase];
  // SPEC 06G: trilha de auditoria inline; o botão mantém o foco e controla a região.
  const [trail, setTrail] = useState(false);
  const trailId = useId();
  return <li className={first ? "grid gap-2 pb-4" : "grid gap-2 border-t border-regua py-4"}>
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="font-semibold">{feedLabel(item.feed)}</span>
      <Badge tone={PHASE_TONE[state.phase]}><Icon size={12} aria-hidden />{state.label}</Badge>
      {item.solicitadaEm && <span className="text-[13px] text-muted-foreground tabular">solicitada {dateTime.format(new Date(item.solicitadaEm))}</span>}
    </div>
    <p className="m-0 text-sm text-muted-foreground">{state.description}{" "}
      {trouxeRegistros(item) && ambiente && <Link to={`/relatorios?raiz=${root}&ambiente=${ambiente}`}
        className="font-medium text-brand underline underline-offset-4">Abrir em Relatórios</Link>}</p>
    <dl className="m-0 grid gap-x-6 gap-y-1 text-[13px] sm:grid-cols-3">
      <Item term="Situação na Receita">{situacaoLabel(item.situacao)}</Item>
      <Item term="Tentativas do worker"><span className="tabular">{item.tentativas ?? "—"}</span></Item>
      <Item term="Atualizada"><span className="tabular">{dateTime.format(new Date(item.atualizadaEm))}</span></Item>
    </dl>
    {item.aguardandoHost && <Alert tone="warning" bodyClassName="grid gap-1">
      <span>Host do arquivo informado pela Receita: <code className="font-mono" translate="no">{item.downloadHost ?? "não informado"}</code></span>
      {item.prazoDownloadAte && <span>Prazo para baixar: até <span className="tabular">{dateTime.format(new Date(item.prazoDownloadAte))}</span> (48 h após a conclusão).</span>}
      <span className="font-normal">Para liberar, autorize este host em{" "}
        <Link to="/configuracoes/receita" className="text-brand underline underline-offset-4">Conexão com a Receita</Link>; as consultas que esperam por ele são retomadas na hora, sem reiniciar nada.{" "}
        {hostConfigurado ? "Há host autorizado neste ambiente, mas não este." : ""}</span>
    </Alert>}
    {item.erro && <p className="m-0 text-[13px] text-destructive">Código <code className="font-mono" translate="no">{item.erro.code}</code></p>}
    <div>
      <Button variant="outline" size="sm" aria-expanded={trail} aria-controls={trailId}
        onClick={() => setTrail((open) => !open)}>{toggleLabel(trail)}</Button>
    </div>
    {/* O alvo do aria-controls existe sempre; a trilha só é montada (e lida) quando aberta. */}
    <div id={trailId}>{trail && <AuditTrail companyId={companyId} jobId={item.jobId} />}</div>
  </li>;
}

function Failure({ error }: { error: ApiError }) {
  const known = refusal(error);
  return <span className="grid gap-1">
    <span>{known ? `${known.title}. ${known.text}` : error.message}</span>
    {isVersionConflict(error) && <span className="font-normal">O ambiente e a versão foram relidos; feche este diálogo e confirme de novo.</span>}
    {error.correlationId && <span className="text-[13px] font-normal">Protocolo para suporte: <code className="font-mono">{error.correlationId}</code></span>}
  </span>;
}

function Item({ term, children }: { term: string; children: ReactNode }) {
  return <div className="grid gap-0.5"><dt className="text-[13px] text-muted-foreground">{term}</dt><dd className="m-0">{children}</dd></div>;
}
