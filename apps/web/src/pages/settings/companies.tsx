import { type FormEvent, useRef, useState } from "react";
import { KeyRound, Pencil, Plus } from "lucide-react";
import { z } from "zod";
import { EmptyState, ErrorState, LoadingState, PendingList } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Panel } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiError, type Company, companySchema } from "@/lib/api";
import { formatRaiz } from "@/lib/acessos";
import { useAuth } from "@/lib/auth";
import { aplicarCodigoSap, codigoSapValido, type CodigoSapSalvo, motivoSomenteLeitura, normalizarCodigoSap, salvarCodigoSap } from "@/lib/codigo-sap";
import { formatCnpj, formatDate, isCnpjShape, normalizeCnpj } from "@/lib/format";
import { can } from "@/lib/permissions";
import { Link } from "@/lib/router";
import { useResource } from "@/lib/use-resource";
import { Modal } from "@/pages/reports/detail-drawer";
import { SettingsLayout } from "./layout";

export default function CompaniesPage() {
  const { session } = useAuth();
  const role = session.status === "authenticated" ? session.user.role : "OPERADOR";
  const canCreate = can(role, "companies.create");
  const manageKeys = can(role, "apiKeys.manage");
  const acessos = session.status === "authenticated" ? session.user.acessos : [];
  const list = useResource((signal) => api("GET", "/companies", z.array(companySchema), undefined, signal), []);
  const [created, setCreated] = useState<string>();
  const [editing, setEditing] = useState<Company>();
  const [saved, setSaved] = useState<CodigoSapSalvo>();

  return <SettingsLayout title="Empresas"
    description="Empresas da apuração. A credencial da Receita de cada empresa fica em Credenciais da Receita.">
    {canCreate
      ? <NewCompany onCreated={(company) => { list.setData((current) => [...(current ?? []), company]); setCreated(company.id); }} />
      : <Alert tone="info">Consulta apenas. Cadastrar empresas e alterar o código SAP são ações restritas a administradores; o servidor também recusa a operação.</Alert>}
    <Panel title="Empresas cadastradas" headingId="empresas-heading"
      description={list.data ? `${list.data.length} empresa(s). O código SAP é da raiz do CNPJ e vale para a matriz e as filiais.` : undefined}
      bodyClassName="p-0">
      <div aria-live="polite">
        {saved && <Alert tone="success" className="m-gutter">
          Código SAP {saved.sapCode} salvo para a raiz {formatRaiz(saved.baseCnpj)}, matriz e filiais.
        </Alert>}
      </div>
      {list.loading && !list.data && <LoadingState label="Carregando empresas" className="p-gutter" />}
      {list.error && <ErrorState error={list.error} onRetry={list.retry} embedded />}
      {list.data && list.data.length === 0 && <EmptyState embedded title="Nenhuma empresa cadastrada">
        {canCreate ? "Use o formulário acima para cadastrar a primeira." : "Peça a um administrador para cadastrar a empresa."}
      </EmptyState>}
      {list.data && list.data.length > 0 && <div className="overflow-x-auto rounded-b-[calc(var(--radius-surface)-1px)]" tabIndex={0} role="region" aria-label="Tabela de empresas">
        <Table className="min-w-[860px]">
          <TableHeader><TableRow className="hover:bg-transparent">
            <TableHead scope="col" className="pl-4 sm:pl-5">CNPJ</TableHead><TableHead scope="col">Razão social</TableHead>
            <TableHead scope="col">Código SAP</TableHead>
            <TableHead scope="col">Cadastrada em</TableHead><TableHead scope="col" className="text-right">Chaves antigas ativas</TableHead>
            {manageKeys && <TableHead scope="col" className="w-px"><span className="sr-only">Ações</span></TableHead>}
          </TableRow></TableHeader>
          <TableBody>{list.data.map((company) => <TableRow key={company.id} data-state={created === company.id ? "selected" : undefined}>
            <TableCell data-ident className="pl-4 font-mono text-[13px] whitespace-nowrap tabular sm:pl-5">{formatCnpj(company.cnpj)}</TableCell>
            <TableCell>{company.legalName}</TableCell>
            <TableCell><SapCodeCell company={company} motivo={motivoSomenteLeitura({ role, acessos }, company.cnpj)}
              explicar={can(role, "companies.sapCode")} onEdit={() => { setSaved(undefined); setEditing(company); }} /></TableCell>
            <TableCell className="whitespace-nowrap tabular">{formatDate(company.createdAt)}</TableCell>
            <TableCell className="text-right tabular">{company.activeKeys}</TableCell>
            {manageKeys && <TableCell className="pr-4 text-right sm:pr-5">
              <Link to={`/configuracoes/chaves?empresa=${company.id}`}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-control border border-input px-2.5 text-[13px] font-medium whitespace-nowrap hover:bg-mesa pointer-coarse:min-h-11">
                <KeyRound size={14} aria-hidden />Credencial<span className="sr-only"> da Receita de {company.legalName}</span>
              </Link>
            </TableCell>}
          </TableRow>)}</TableBody>
        </Table>
      </div>}
    </Panel>
    <PendingList ids={["edicaoEmpresa"]} />
    <Modal open={editing !== undefined} onDismiss={() => setEditing(undefined)} headingId="codigo-sap-heading"
      title={editing ? `Código SAP da raiz ${formatRaiz(editing.cnpj.slice(0, 8))}` : "Código SAP"}
      description="Um código por empresa: vale para a matriz e todas as filiais desta raiz.">
      {editing && <SapCodeForm key={editing.id} company={editing}
        cnpjs={(list.data ?? []).filter((item) => item.cnpj.slice(0, 8) === editing.cnpj.slice(0, 8)).map((item) => item.cnpj)}
        onSaved={(result) => { list.setData((current) => aplicarCodigoSap(current ?? [], result)); setSaved(result); setEditing(undefined); }} />}
    </Modal>
  </SettingsLayout>;
}

/** Código da raiz. Sem permissão, o motivo aparece em texto: por linha só quando a pessoa altera outras empresas. */
function SapCodeCell({ company, motivo, explicar, onEdit }: {
  company: Company; motivo?: string; explicar: boolean; onEdit(): void;
}) {
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
    {company.sapCode
      ? <span className="font-medium tabular">{company.sapCode}</span>
      : <span className="text-[13px] whitespace-nowrap text-muted-foreground">Não cadastrado</span>}
    {!motivo && <Button variant="outline" size="sm" onClick={onEdit}>
      {company.sapCode ? <Pencil size={14} aria-hidden /> : <Plus size={14} aria-hidden />}
      {company.sapCode ? "Alterar" : "Cadastrar"}<span className="sr-only"> código SAP de {company.legalName}</span>
    </Button>}
    {motivo && explicar && <span className="text-[13px] text-muted-foreground">{motivo}</span>}
  </div>;
}

function SapCodeForm({ company, cnpjs, onSaved }: { company: Company; cnpjs: string[]; onSaved(result: CodigoSapSalvo): void }) {
  const [code, setCode] = useState(company.sapCode ?? "");
  const [fieldError, setFieldError] = useState<string>();
  const [failure, setFailure] = useState<ApiError>();
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  /** O erro do campo não é anunciado sozinho: o foco volta ao campo, que o lê por aria-describedby. */
  function rejectField(message: string) {
    setFieldError(message);
    form.current?.querySelector("input")?.focus();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setFieldError(undefined); setFailure(undefined);
    if (!codigoSapValido(code)) return rejectField("Informe os 4 caracteres do código, só letras e números.");
    setBusy(true);
    try {
      onSaved(await salvarCodigoSap(company.id, normalizarCodigoSap(code)));
    } catch (error) {
      const known = error instanceof ApiError ? error : new ApiError(0, "Não foi possível salvar o código SAP.");
      if (known.status === 409 || known.fields.code) rejectField(known.fields.code ?? known.message);
      else setFailure(known);
    } finally { setBusy(false); }
  }

  return <form ref={form} onSubmit={submit} noValidate className="grid gap-4">
    <div className="text-sm">
      <p className="m-0 font-medium">CNPJs cadastrados que usam este código</p>
      <ul className="m-0 mt-1 grid list-none gap-0.5 p-0 font-mono text-[13px] text-muted-foreground">
        {cnpjs.map((cnpj) => <li key={cnpj}>{formatCnpj(cnpj)}</li>)}
      </ul>
    </div>
    <Field label="Código SAP" hint="4 letras ou números. Zeros à esquerda contam: 0001 é diferente de 1." error={fieldError}>{(props) =>
      <Input {...props} value={code} inputMode="text" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={12}
        placeholder="0001" onChange={(event) => setCode(event.target.value)} onBlur={() => setCode(normalizarCodigoSap)} />}</Field>
    {company.sapCode && <p className="m-0 text-[13px] text-muted-foreground">
      A alteração vale para as próximas importações. Os lotes já gravados não mudam.
    </p>}
    {failure && <Alert>{failure.message}{failure.correlationId &&
      <span className="mt-1 block text-[13px] text-tinta-2">Protocolo para suporte: <code className="font-mono">{failure.correlationId}</code></span>}</Alert>}
    <div className="flex justify-end">
      <Button type="submit" aria-disabled={busy || undefined}>{busy ? "Salvando…" : "Salvar código"}</Button>
    </div>
  </form>;
}

function NewCompany({ onCreated }: { onCreated(company: Company): void }) {
  const [cnpj, setCnpj] = useState("");
  const [legalName, setLegalName] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string>();
  const [done, setDone] = useState<Company>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found: Record<string, string> = {};
    if (!isCnpjShape(cnpj)) found.cnpj = "Informe os 14 caracteres do CNPJ";
    if (!legalName.trim()) found.legalName = "Informe a razão social";
    setErrors(found); setFormError(undefined); setDone(undefined);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const company = await api("POST", "/companies", companySchema, { cnpj: normalizeCnpj(cnpj), legalName: legalName.trim() });
      onCreated(company);
      setDone(company);
      setCnpj(""); setLegalName("");
    } catch (failure) {
      if (failure instanceof ApiError) { setErrors(failure.fields); setFormError(failure.message); }
      else setFormError("Não foi possível cadastrar a empresa.");
    } finally { setBusy(false); }
  }

  return <Panel title="Cadastrar empresa" headingId="cadastrar-empresa-heading">
    <form onSubmit={submit} noValidate className="grid gap-4 md:grid-cols-[minmax(0,14rem)_1fr_auto] md:items-start">
      <Field label="CNPJ" hint="Numérico ou alfanumérico." error={errors.cnpj}>{(props) =>
        <Input {...props} value={cnpj} inputMode="text" autoComplete="off" maxLength={18} placeholder="00.000.000/0000-00"
          onChange={(event) => setCnpj(event.target.value)} onBlur={() => setCnpj((value) => formatCnpj(value))} />}</Field>
      <Field label="Razão social" error={errors.legalName}>{(props) =>
        <Input {...props} value={legalName} maxLength={160} autoComplete="off" onChange={(event) => setLegalName(event.target.value)} />}</Field>
      <Button type="submit" disabled={busy} className="md:mt-[1.65rem]"><Plus size={16} aria-hidden />{busy ? "Salvando…" : "Cadastrar"}</Button>
    </form>
    {formError && !errors.cnpj && !errors.legalName && <Alert className="mt-4">{formError}</Alert>}
    {done && <Alert tone="success" className="mt-4">
      {done.legalName} cadastrada.{" "}
      <Link to={`/configuracoes/chaves?empresa=${done.id}`} className="underline underline-offset-4">Cadastrar credencial da Receita</Link>
    </Alert>}
  </Panel>;
}
