import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Check, CircleDot, KeyRound, X } from "lucide-react";
import { z } from "zod";
import { ConfirmRootDialog } from "@/components/confirm-root-dialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge, type BadgeTone, Panel } from "@/components/ui/card";
import { Field, Input, Label, PasswordInput, Select } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiError, apiKeySchema, type ApiKey, type Company, companySchema, environmentLabel } from "@/lib/api";
import { formatCnpj, formatDate } from "@/lib/format";
import {
  type AmbienteReal, AMBIENTES_REAIS, ambienteReal, classifyTest, cofreLabel, type ConnectionTest, fetchCredential, fetchStatus, fetchTest,
  isNumericRoot, isVersionConflict, newKey, pinAmbientes, type PinnedOrder, POLL_MS, type Phase, refusal, revokeCredential, rootOf, type RfbStatus,
  saveCredential, SIGLA, staleRefresh, startTest, validateCredential,
} from "@/lib/receita";
import { Link, navigate, usePath, useSearch } from "@/lib/router";
import { parseCompanyParam } from "@/lib/url-state";
import { useResource } from "@/lib/use-resource";
import { SettingsLayout } from "./layout";

const asApiError = (failure: unknown) => failure instanceof ApiError ? failure : new ApiError(0, "Falha inesperada. Tente novamente.");
const PHASE_TONE: Record<Phase, BadgeTone> = { andamento: "info", sucesso: "success", falha: "danger", incerta: "warning", aguardando: "warning" };

export default function ApiKeysPage() {
  const path = usePath();
  const search = useSearch();
  const companies = useResource((signal) => api("GET", "/companies", z.array(companySchema), undefined, signal), []);
  const status = useResource((signal) => fetchStatus(signal), []);
  const requested = parseCompanyParam(search);
  const rawParam = new URLSearchParams(search).get("empresa");
  const [unknown, setUnknown] = useState(false);
  const selectId = useId();
  const list = companies.data;
  const company = list?.find((item) => item.id === requested);
  // SPEC 06F-2: a ordem dos painéis (o ativo primeiro) é fixada uma vez por empresa; trocar o ambiente não reordena.
  const [pinned, setPinned] = useState<PinnedOrder>();
  if (company) {
    const next = pinAmbientes(pinned, company.id, status.data?.ambiente);
    if (next && next !== pinned) setPinned(next);
  }
  const order = company && pinned?.company === company.id ? pinned.order : [...AMBIENTES_REAIS];

  useEffect(() => {
    if (!list) return;
    if (rawParam !== null && !company) { setUnknown(true); navigate(path, true); return; }
    if (rawParam === null && list.length > 0) navigate(`${path}?empresa=${list[0].id}`, true);
  }, [list, rawParam, company, path]);

  return <SettingsLayout title="Credenciais da Receita"
    description="Client ID e client secret de cada empresa ficam cifrados no cofre local. O segredo nunca volta para a tela; do client ID só os quatro últimos caracteres.">
    {unknown && <Alert tone="warning" bodyClassName="flex items-start justify-between gap-3">
      <span>A empresa indicada no endereço não foi encontrada. Selecione outra.</span>
      <Button variant="ghost" size="sm" onClick={() => setUnknown(false)}>Dispensar</Button>
    </Alert>}
    <VaultStatus status={status.data} error={status.error} loading={status.loading} onRetry={status.retry} />
    {companies.loading && !list && <LoadingState label="Carregando empresas" />}
    {companies.error && <ErrorState error={companies.error} onRetry={companies.retry} />}
    {list && list.length === 0 && <EmptyState title="Nenhuma empresa cadastrada"
      action={<Link to="/configuracoes/empresas" className="text-sm font-medium text-brand underline underline-offset-4">Cadastrar empresa</Link>}>
      Cadastre a empresa antes de guardar a credencial da Receita.
    </EmptyState>}
    {list && list.length > 0 && <div className="grid gap-1.5 sm:max-w-md">
      <Label htmlFor={selectId}>Empresa</Label>
      <Select id={selectId} value={company?.id ?? ""} onChange={(event) => navigate(`${path}?empresa=${event.target.value}`, true)}>
        {!company && <option value="" disabled>Selecione</option>}
        {list.map((item) => <option key={item.id} value={item.id}>{item.legalName} · {formatCnpj(item.cnpj)}</option>)}
      </Select>
    </div>}
    {company && <Alert tone="info">O mesmo client_id usa um único segredo em QAS e PRD; gravar aqui substitui o dos dois.</Alert>}
    {/* SPEC 06F-2: uma credencial por ambiente, o ativo primeiro; só o ativo tem teste de conexão. */}
    {company && order.map((ambiente) => <CredentialPanel key={`${company.id}-${ambiente}`}
      company={company} ambiente={ambiente} status={status.data} active={status.data?.ambiente === ambiente} onStale={staleRefresh(status.retry)} />)}
    {company && <LegacyKeys key={`legado-${company.id}`} company={company} />}
  </SettingsLayout>;
}

function VaultStatus({ status, error, loading, onRetry }: {
  status?: RfbStatus; error?: ApiError; loading: boolean; onRetry(): void;
}) {
  if (loading && !status) return <LoadingState label="Consultando o cofre" lines={1} />;
  if (error) return <ErrorState title="Não foi possível consultar o cofre" error={error} onRetry={onRetry} />;
  if (!status) return null;
  const ok = status.cofre === "OK";
  return <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
    <span className="font-medium">Cofre:</span>
    <Badge tone={ok ? "success" : "warning"}>{ok ? <Check size={12} aria-hidden /> : <X size={12} aria-hidden />}{cofreLabel[status.cofre]}</Badge>
    <span className="font-medium sm:ml-3">Modo real:</span>
    <Badge tone={status.modoReal ? "info" : "neutral"}>{status.modoReal ? "Ligado" : "Desligado"}</Badge>
    {status.modoReal && <><span className="font-medium sm:ml-3">Ambiente:</span>
      <Badge tone={ambienteReal(status.ambiente).tom}>{ambienteReal(status.ambiente).nome}</Badge></>}
    {!ok && <span className="text-muted-foreground">Sem cofre disponível não é possível gravar, substituir nem revogar. Veja docs/CONEXAO-RFB.md.</span>}
  </div>;
}

type TestTrack = { id: string; result?: ConnectionTest; error?: ApiError; polling: boolean };

type FrozenTest = { versao: number; ambiente: AmbienteReal };

function CredentialPanel({ company, ambiente, status, active, onStale }: {
  company: Company; ambiente: AmbienteReal; status?: RfbStatus; active: boolean; onStale(): void;
}) {
  const credential = useResource((signal) => fetchCredential(company.id, ambiente, signal), [company.id, ambiente]);
  const headingId = useId();
  const form = useRef<HTMLFormElement>(null);
  const [frozen, setFrozen] = useState<FrozenTest>();
  const [values, setValues] = useState({ clientId: "", clientSecret: "" });
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [formError, setFormError] = useState<ApiError>();
  const [done, setDone] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [dialogKey, setDialogKey] = useState(newKey);
  const [dialogError, setDialogError] = useState<ApiError>();
  const [test, setTest] = useState<TestTrack>();
  const root = rootOf(company.cnpj);
  const vaultOk = status?.cofre === "OK";
  const hasCredential = credential.data?.situacao === "ATIVA";
  const sigla = SIGLA[ambiente];

  // Acompanhamento local do teste: a cada 15 s enquanto aguarda e a página estiver aberta; botão Atualizar ao lado.
  const pollId = test?.polling ? test.id : undefined;
  useEffect(() => {
    if (!pollId) return;
    const controller = new AbortController();
    const tick = () => fetchTest(company.id, pollId, controller.signal)
      .then((result) => setTest((current) => current?.id === pollId
        ? { ...current, result, error: undefined, polling: result.estado === "AGUARDANDO" } : current))
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setTest((current) => current?.id === pollId ? { ...current, error: asApiError(failure), polling: false } : current);
      });
    void tick();
    const timer = window.setInterval(() => void tick(), POLL_MS);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [company.id, pollId]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const found = validateCredential(values.clientId, values.clientSecret);
    setErrors(found); setFormError(undefined); setDone(undefined);
    if (found.clientId || found.clientSecret) {
      // Foco no primeiro campo inválido depois do render (o id vem do Field, que liga o rótulo).
      window.requestAnimationFrame(() => form.current?.querySelector<HTMLInputElement>("[aria-invalid=true]")?.focus());
      return;
    }
    setBusy(true);
    try {
      credential.setData(await saveCredential(company.id, ambiente, values.clientId, values.clientSecret));
      setDone(hasCredential ? `Credencial de ${sigla} substituída no cofre. A anterior foi revogada.` : `Credencial de ${sigla} gravada no cofre.`);
    } catch (failure) {
      setFormError(asApiError(failure));
    } finally {
      setValues({ clientId: "", clientSecret: "" }); // os dois campos saem da memória da tela com ou sem sucesso
      setBusy(false);
    }
  }

  async function revoke() {
    setFormError(undefined); setDone(undefined);
    try {
      await revokeCredential(company.id, ambiente);
      credential.setData({ ambiente, sigla, situacao: "SEM", clientIdFinal: null, atualizadaEm: null });
      setTest(undefined);
      setDone(`Credencial de ${sigla} revogada. O segredo só é apagado do cofre se nenhum ambiente o usar.`);
    } catch (failure) {
      setFormError(asApiError(failure));
    } finally { setConfirmRevoke(false); }
  }

  function openTest() {
    // Congela ambiente e versão ao abrir: se a configuração mudar, o servidor recusa (409) e é preciso reabrir.
    if (!status?.ambiente || status.versaoConfiguracao === null) return;
    setFrozen({ versao: status.versaoConfiguracao, ambiente: status.ambiente });
    setDialogKey(newKey()); setDialogError(undefined); setDialog(true);
  }

  async function confirmTest(typed: string) {
    if (!frozen) return;
    setBusy(true); setDialogError(undefined);
    try {
      const created = await startTest(company.id, typed, frozen.versao, dialogKey);
      setTest({ id: created.testeId, polling: true });
      setDialog(false);
    } catch (failure) {
      const error = asApiError(failure);
      setDialogError(error);
      if (isVersionConflict(error)) onStale(); // relê o /status; o envio não é repetido sozinho
    } finally { setBusy(false); }
  }

  const testState = test?.result ? classifyTest(test.result) : undefined;
  const info = ambienteReal(ambiente);
  const frozenInfo = ambienteReal(frozen?.ambiente);
  const canTest = Boolean(status?.modoReal) && isNumericRoot(root) && status?.versaoConfiguracao !== null;
  return <Panel headingId={headingId}
    title={<span className="inline-flex flex-wrap items-center gap-2">Credencial de {sigla}{active && <Badge tone="neutral">Ambiente ativo</Badge>}</span>}
    description={`${company.legalName} · ${formatCnpj(company.cnpj)} · ${info.nome}`}>
    <div className="grid gap-5">
      {credential.loading && !credential.data && <LoadingState label="Carregando a credencial" lines={2} />}
      {credential.error && <ErrorState embedded className="-mx-gutter" error={credential.error} onRetry={credential.retry} />}
      {credential.data && <dl className="m-0 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
        <Item term="Situação">{hasCredential
          ? <Badge tone="success"><KeyRound size={12} aria-hidden />Ativa</Badge>
          : <Badge tone="neutral">Sem credencial</Badge>}</Item>
        <Item term="Client ID">{hasCredential ? <span className="font-mono" translate="no">••••{credential.data.clientIdFinal}</span> : "—"}</Item>
        <Item term="Gravada em">{credential.data.atualizadaEm ? <span className="tabular">{formatDate(credential.data.atualizadaEm)}</span> : "—"}</Item>
      </dl>}

      <form ref={form} onSubmit={save} noValidate autoComplete="off" className="grid gap-4 border-t border-regua pt-4 md:grid-cols-[1fr_1fr_auto] md:items-start">
        <Field label="Client ID" error={errors.clientId}>{(props) =>
          <Input {...props} name={`client_id_${ambiente}`} value={values.clientId} maxLength={512} spellCheck={false} autoComplete="off"
            className="font-mono" disabled={busy || !vaultOk} onChange={(event) => setValues({ ...values, clientId: event.target.value })} />}</Field>
        <Field label="Client secret" error={errors.clientSecret}>{(props) =>
          <PasswordInput {...props} name={`client_secret_${ambiente}`} value={values.clientSecret} maxLength={512} spellCheck={false}
            autoComplete="new-password" disabled={busy || !vaultOk} onChange={(event) => setValues({ ...values, clientSecret: event.target.value })} />}</Field>
        <Button type="submit" disabled={busy || !vaultOk} className="md:mt-[1.65rem]">
          {busy ? "Gravando…" : hasCredential ? `Substituir credencial de ${sigla}` : `Gravar credencial de ${sigla}`}</Button>
      </form>
      {!vaultOk && status && <p className="m-0 text-[13px] text-muted-foreground">Campos desabilitados: o cofre está {cofreLabel[status.cofre].toLowerCase()}.</p>}
      {formError && <FailureNote error={formError} />}
      {done && <Alert tone="success">{done}</Alert>}

      {hasCredential && <div className="grid gap-3 border-t border-regua pt-4">
        <div className="flex flex-wrap items-center gap-2">
          {active && <Button variant="outline" disabled={!canTest} onClick={openTest}>Testar conexão</Button>}
          {confirmRevoke
            ? <span className="inline-flex flex-wrap gap-2">
                <Button variant="destructive" onClick={() => void revoke()}>Confirmar revogação</Button>
                <Button variant="ghost" onClick={() => setConfirmRevoke(false)}>Cancelar</Button>
              </span>
            : <Button variant="ghost" disabled={!vaultOk} onClick={() => setConfirmRevoke(true)}>Revogar credencial de {sigla}</Button>}
        </div>
        {active && !status?.modoReal && <p className="m-0 text-[13px] text-muted-foreground">Testar conexão exige o modo real ligado nesta instalação.</p>}
        {active && status?.modoReal && !isNumericRoot(root) && <p className="m-0 text-[13px] text-muted-foreground">A Receita só aceita raiz numérica de 8 dígitos.</p>}
        {active
          ? <p className="m-0 text-[13px] text-muted-foreground">O teste pede um token à Receita no ambiente ativo ({info.nome}) e o guarda só na memória do worker. Usa 1 dos {status?.tokensPorHora ?? 2} tokens por hora da credencial, somando os dois ambientes; não abre consulta.</p>
          : <p className="m-0 text-[13px] text-muted-foreground">Teste de conexão só no ambiente ativo. Troque o ambiente em Configurações › Conexão com a Receita.</p>}
        {test && <div role="status" aria-atomic="true" className="grid gap-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">Teste de conexão:</span>
            {testState
              ? <Badge tone={PHASE_TONE[testState.phase]}><PhaseIcon phase={testState.phase} />{testState.label}</Badge>
              : <Badge tone="info"><CircleDot size={12} aria-hidden />Aguardando worker</Badge>}
            <Button variant="ghost" size="sm" onClick={() => setTest({ ...test, polling: true, error: undefined })}>Atualizar</Button>
          </div>
          {testState && <span className="text-muted-foreground">{testState.description}</span>}
          {test.result?.codigo && test.result.estado !== "OK" && <span className="text-[13px] text-tinta-2">Código: <code className="font-mono" translate="no">{test.result.codigo}</code></span>}
          {test.polling && <span className="text-[13px] text-muted-foreground">Consultando a cada {POLL_MS / 1000} s enquanto esta página estiver aberta.</span>}
          {test.error && <ErrorState embedded className="-mx-gutter" title="Não foi possível consultar o teste" error={test.error}
            onRetry={() => setTest({ ...test, polling: true, error: undefined })} />}
        </div>}
      </div>}
    </div>
    {frozen && <ConfirmRootDialog open={dialog} title={`Testar conexão com a Receita · ${frozenInfo.nome}`} root={root} confirmLabel="Pedir token à Receita"
      busy={busy} blocked={isVersionConflict(dialogError)} onClose={() => setDialog(false)} onConfirm={(typed) => void confirmTest(typed)}
      error={dialogError && <FailureText error={dialogError} />}>
      <dl className="m-0 grid gap-2 text-sm">
        <Item term="Empresa">{company.legalName}</Item>
        <Item term="Credencial">••••{credential.data?.clientIdFinal}</Item>
        <Item term="Ambiente">{frozenInfo.nome}{frozen && <> · versão <span className="tabular">{frozen.versao}</span> da configuração</>}</Item>
        <Item term="O que acontece">Um pedido de token à Receita Federal. Nenhum dado fiscal é consultado.</Item>
      </dl>
    </ConfirmRootDialog>}
  </Panel>;
}

function FailureText({ error }: { error: ApiError }) {
  const known = refusal(error);
  return <span className="grid gap-1">
    <span>{known ? `${known.title}. ${known.text}` : error.message}</span>
    {isVersionConflict(error) && <span className="font-normal">O ambiente e a versão foram relidos; feche este diálogo e abra de novo para conferir.</span>}
    {error.correlationId && <span className="text-[13px] font-normal">Protocolo para suporte: <code className="font-mono">{error.correlationId}</code></span>}
  </span>;
}

function FailureNote({ error }: { error: ApiError }) {
  return <Alert><FailureText error={error} /></Alert>;
}

function Item({ term, children }: { term: string; children: ReactNode }) {
  return <div className="grid gap-0.5"><dt className="text-[13px] text-muted-foreground">{term}</dt><dd className="m-0">{children}</dd></div>;
}

function PhaseIcon({ phase }: { phase: Phase }) {
  const Icon = phase === "sucesso" ? Check : phase === "falha" ? X : CircleDot;
  return <Icon size={12} aria-hidden />;
}

/** Chaves de API antigas (antes da 06D): só listar e revogar; não há cadastro novo. */
function LegacyKeys({ company }: { company: Company }) {
  const keys = useResource((signal) => api("GET", `/companies/${company.id}/api-keys`, z.array(apiKeySchema), undefined, signal), [company.id]);
  const [confirming, setConfirming] = useState<string>();
  const [message, setMessage] = useState<string>();
  if (!keys.data || keys.data.length === 0) return null;

  async function revoke(key: ApiKey) {
    try {
      await api("DELETE", `/companies/${company.id}/api-keys/${key.id}`, z.undefined());
      keys.setData((keys.data ?? []).map((item) => item.id === key.id ? { ...item, revokedAt: new Date().toISOString() } : item));
      setMessage(`Chave “${key.label}” revogada.`);
    } catch (failure) {
      setMessage(failure instanceof ApiError ? failure.message : "Não foi possível revogar a chave.");
    } finally { setConfirming(undefined); }
  }

  return <Panel title="Chaves de API antigas" headingId="chaves-antigas-heading" bodyClassName="p-0"
    description="Cadastradas antes do cofre e não usadas nas consultas. Podem ser revogadas.">
    {message && <p role="status" className="m-0 px-gutter pt-3 text-sm">{message}</p>}
    <div className="overflow-x-auto rounded-b-[calc(var(--radius-surface)-1px)]" tabIndex={0} role="region" aria-label="Tabela de chaves de API antigas">
      <Table className="min-w-[600px]">
        <TableHeader><TableRow className="hover:bg-transparent">
          <TableHead scope="col" className="pl-4 sm:pl-5">Nome</TableHead><TableHead scope="col">Ambiente</TableHead><TableHead scope="col">Chave</TableHead>
          <TableHead scope="col">Situação</TableHead><TableHead scope="col" className="w-px"><span className="sr-only">Ações</span></TableHead>
        </TableRow></TableHeader>
        <TableBody>{keys.data.map((key) => <TableRow key={key.id}>
          <TableCell className="pl-4 sm:pl-5">{key.label}</TableCell>
          <TableCell>{environmentLabel[key.environment]}</TableCell>
          <TableCell className="font-mono text-[13px]">••••{key.lastFour}</TableCell>
          <TableCell>{key.revokedAt ? <Badge tone="danger">Revogada</Badge> : <Badge tone="neutral">Ativa</Badge>}</TableCell>
          <TableCell className="pr-4 text-right whitespace-nowrap sm:pr-5">
            {!key.revokedAt && (confirming === key.id
              ? <span className="inline-flex gap-2">
                  <Button variant="destructive" size="sm" onClick={() => void revoke(key)}>Confirmar revogação</Button>
                  <Button variant="ghost" size="sm" onClick={() => setConfirming(undefined)}>Cancelar</Button>
                </span>
              : <Button variant="outline" size="sm" onClick={() => setConfirming(key.id)}>Revogar<span className="sr-only"> {key.label}</span></Button>)}
          </TableCell>
        </TableRow>)}</TableBody>
      </Table>
    </div>
  </Panel>;
}
