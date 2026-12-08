import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { z } from "zod";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge, Panel } from "@/components/ui/card";
import { Field, Input, Label, PasswordInput, Select } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiError, apiKeySchema, type ApiKey, type Company, companySchema, environmentLabel, environmentSchema } from "@/lib/api";
import { formatCnpj, formatDate } from "@/lib/format";
import { Link, navigate, usePath, useSearch } from "@/lib/router";
import { parseCompanyParam } from "@/lib/url-state";
import { useResource } from "@/lib/use-resource";
import { SettingsLayout } from "./layout";

export default function ApiKeysPage() {
  const path = usePath();
  const search = useSearch();
  const companies = useResource((signal) => api("GET", "/companies", z.array(companySchema), undefined, signal), []);
  const requested = parseCompanyParam(search);
  const rawParam = new URLSearchParams(search).get("empresa");
  const [unknown, setUnknown] = useState(false);
  const selectId = useId();
  const list = companies.data;
  const company = list?.find((item) => item.id === requested);

  // ?empresa desconhecido ou inválido: avisa e limpa; sem parâmetro, seleciona a primeira empresa.
  useEffect(() => {
    if (!list) return;
    if (rawParam !== null && !company) { setUnknown(true); navigate(path, true); return; }
    if (rawParam === null && list.length > 0) navigate(`${path}?empresa=${list[0].id}`, true);
  }, [list, rawParam, company, path]);

  const updateCount = (id: string, activeKeys: number) =>
    companies.setData((current) => current?.map((item) => item.id === id ? { ...item, activeKeys } : item));

  return <SettingsLayout title="Chaves de API"
    description="Chaves usadas nas consultas à Receita. São cifradas antes de ir ao banco e nunca voltam para a tela.">
    <Alert tone="warning">Ambiente local de demonstração: cadastre somente valores sintéticos.</Alert>
    {unknown && <Alert tone="warning" bodyClassName="flex items-start justify-between gap-3">
      <span>A empresa indicada no endereço não foi encontrada. Selecione outra.</span>
      <Button variant="ghost" size="sm" onClick={() => setUnknown(false)}>Dispensar</Button>
    </Alert>}
    {companies.loading && !list && <LoadingState label="Carregando empresas" />}
    {companies.error && <ErrorState error={companies.error} onRetry={companies.retry} />}
    {list && list.length === 0 && <EmptyState title="Nenhuma empresa cadastrada"
      action={<Link to="/configuracoes/empresas" className="text-sm font-medium text-brand underline underline-offset-4">Cadastrar empresa</Link>}>
      Cadastre a empresa antes de adicionar a chave de API.
    </EmptyState>}
    {list && list.length > 0 && <div className="grid gap-1.5 sm:max-w-md">
      <Label htmlFor={selectId}>Empresa</Label>
      <Select id={selectId} value={company?.id ?? ""} onChange={(event) => navigate(`${path}?empresa=${event.target.value}`, true)}>
        {!company && <option value="" disabled>Selecione</option>}
        {list.map((item) => <option key={item.id} value={item.id}>{item.legalName} · {formatCnpj(item.cnpj)}</option>)}
      </Select>
    </div>}
    {company && <ApiKeys key={company.id} company={company} onCount={(count) => updateCount(company.id, count)} />}
  </SettingsLayout>;
}

function ApiKeys({ company, onCount }: { company: Company; onCount(count: number): void }) {
  const keys = useResource((signal) => api("GET", `/companies/${company.id}/api-keys`, z.array(apiKeySchema), undefined, signal), [company.id]);
  const [form, setForm] = useState({ label: "", environment: "homologacao", secret: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string>();
  const panel = useRef<HTMLDivElement>(null);

  const sync = (next: ApiKey[]) => {
    keys.setData(next);
    onCount(next.filter((key) => !key.revokedAt).length);
  };
  const focusHeading = () => panel.current?.querySelector<HTMLElement>("#chaves-heading")?.focus();

  async function add(event: FormEvent) {
    event.preventDefault();
    const found: Record<string, string> = {};
    if (!form.label.trim()) found.label = "Informe um nome para a chave";
    if (form.secret.length < 8) found.secret = "A chave tem ao menos 8 caracteres";
    else if (form.secret !== form.secret.trim()) found.secret = "Remova espaços no início ou no fim";
    setErrors(found); setFormError(undefined); setDone(undefined);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const created = await api("POST", `/companies/${company.id}/api-keys`, apiKeySchema, {
        label: form.label.trim(), environment: environmentSchema.parse(form.environment), secret: form.secret,
      });
      sync([created, ...(keys.data ?? [])]);
      setForm({ ...form, label: "", secret: "" }); // o segredo sai da memória da tela assim que é salvo
      setDone("Chave salva e cifrada. Ela não poderá ser exibida novamente.");
    } catch (failure) {
      if (failure instanceof ApiError) { setErrors(failure.fields); setFormError(failure.message); }
      else setFormError("Não foi possível salvar a chave.");
    } finally { setBusy(false); }
  }

  async function revoke(key: ApiKey) {
    try {
      await api("DELETE", `/companies/${company.id}/api-keys/${key.id}`, z.undefined());
      sync((keys.data ?? []).map((item) => item.id === key.id ? { ...item, revokedAt: new Date().toISOString() } : item));
      setDone(`Chave “${key.label}” revogada.`);
    } catch (failure) {
      setFormError(failure instanceof ApiError ? failure.message : "Não foi possível revogar a chave.");
    } finally { setConfirming(undefined); focusHeading(); }
  }

  const active = keys.data?.filter((key) => !key.revokedAt).length;
  return <div ref={panel} className="grid grid-cols-[minmax(0,1fr)] gap-5">
    <Panel title="Adicionar chave" headingId="adicionar-chave-heading" description={`${company.legalName} · ${formatCnpj(company.cnpj)}`}>
      <form onSubmit={add} noValidate autoComplete="off" className="grid gap-4 md:grid-cols-[1fr_11rem_1.4fr_auto] md:items-start">
        <Field label="Nome da chave" error={errors.label}>{(props) =>
          <Input {...props} value={form.label} maxLength={80} placeholder="Ex.: Receita Integra" onChange={(event) => setForm({ ...form, label: event.target.value })} />}</Field>
        <Field label="Ambiente">{(props) =>
          <Select {...props} value={form.environment} onChange={(event) => setForm({ ...form, environment: event.target.value })}>
            <option value="homologacao">Homologação</option><option value="producao">Produção</option></Select>}</Field>
        <Field label="Chave de API" error={errors.secret}>{(props) =>
          <PasswordInput {...props} autoComplete="new-password" spellCheck={false} maxLength={512} value={form.secret}
            onChange={(event) => setForm({ ...form, secret: event.target.value })} />}</Field>
        <Button type="submit" disabled={busy} className="md:mt-[1.65rem]">{busy ? "Salvando…" : "Salvar chave"}</Button>
      </form>
      {formError && !errors.label && !errors.secret && <Alert className="mt-4">{formError}</Alert>}
      {done && <Alert tone="success" className="mt-4">{done}</Alert>}
    </Panel>
    <Panel title="Chaves cadastradas" headingId="chaves-heading" bodyClassName="p-0"
      description={active === undefined ? undefined : `${active} ativa(s) de ${keys.data?.length ?? 0}. Só os quatro últimos caracteres ficam visíveis.`}>
      {keys.loading && !keys.data && <LoadingState label="Carregando chaves" className="p-gutter" />}
      {keys.error && <ErrorState error={keys.error} onRetry={keys.retry} embedded />}
      {keys.data && keys.data.length === 0 && <EmptyState embedded title="Nenhuma chave cadastrada para esta empresa" />}
      {keys.data && keys.data.length > 0 && <div className="overflow-x-auto rounded-b-[calc(var(--radius-surface)-1px)]" tabIndex={0} role="region" aria-label="Tabela de chaves de API">
        <Table className="min-w-[680px]">
          <TableHeader><TableRow className="hover:bg-transparent">
            <TableHead scope="col" className="pl-4 sm:pl-5">Nome</TableHead><TableHead scope="col">Ambiente</TableHead><TableHead scope="col">Chave</TableHead>
            <TableHead scope="col">Criada em</TableHead><TableHead scope="col">Situação</TableHead><TableHead scope="col" className="w-px"><span className="sr-only">Ações</span></TableHead>
          </TableRow></TableHeader>
          <TableBody>{keys.data.map((key) => <TableRow key={key.id}>
            <TableCell className="pl-4 sm:pl-5">{key.label}</TableCell>
            <TableCell><Badge tone={key.environment === "producao" ? "info" : "neutral"}>{environmentLabel[key.environment]}</Badge></TableCell>
            <TableCell className="font-mono text-[13px]">••••{key.lastFour}</TableCell>
            <TableCell className="whitespace-nowrap tabular">{formatDate(key.createdAt)}</TableCell>
            <TableCell>{key.revokedAt ? <Badge tone="danger">Revogada</Badge> : <Badge tone="success">Ativa</Badge>}</TableCell>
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
      </div>}
    </Panel>
  </div>;
}
