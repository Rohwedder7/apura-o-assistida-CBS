import { type FormEvent, useState } from "react";
import { KeyRound, Plus } from "lucide-react";
import { z } from "zod";
import { EmptyState, ErrorState, LoadingState, PendingList } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Panel } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiError, type Company, companySchema } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { formatCnpj, formatDate, isCnpjShape, normalizeCnpj } from "@/lib/format";
import { can } from "@/lib/permissions";
import { Link } from "@/lib/router";
import { useResource } from "@/lib/use-resource";
import { SettingsLayout } from "./layout";

export default function CompaniesPage() {
  const { session } = useAuth();
  const role = session.status === "authenticated" ? session.user.role : "OPERADOR";
  const canCreate = can(role, "companies.create");
  const manageKeys = can(role, "apiKeys.manage");
  const list = useResource((signal) => api("GET", "/companies", z.array(companySchema), undefined, signal), []);
  const [created, setCreated] = useState<string>();

  return <SettingsLayout title="Empresas"
    description="Empresas da apuração. A credencial da Receita de cada empresa fica em Credenciais da Receita.">
    {canCreate
      ? <NewCompany onCreated={(company) => { list.setData((current) => [...(current ?? []), company]); setCreated(company.id); }} />
      : <Alert tone="info">Consulta apenas. Cadastrar empresas é restrito a administradores; o servidor também recusa a operação.</Alert>}
    <Panel title="Empresas cadastradas" headingId="empresas-heading"
      description={list.data ? `${list.data.length} empresa(s)` : undefined} bodyClassName="p-0">
      {list.loading && !list.data && <LoadingState label="Carregando empresas" className="p-gutter" />}
      {list.error && <ErrorState error={list.error} onRetry={list.retry} embedded />}
      {list.data && list.data.length === 0 && <EmptyState embedded title="Nenhuma empresa cadastrada">
        {canCreate ? "Use o formulário acima para cadastrar a primeira." : "Peça a um administrador para cadastrar a empresa."}
      </EmptyState>}
      {list.data && list.data.length > 0 && <div className="overflow-x-auto rounded-b-[calc(var(--radius-surface)-1px)]" tabIndex={0} role="region" aria-label="Tabela de empresas">
        <Table className="min-w-[680px]">
          <TableHeader><TableRow className="hover:bg-transparent">
            <TableHead scope="col" className="pl-4 sm:pl-5">CNPJ</TableHead><TableHead scope="col">Razão social</TableHead>
            <TableHead scope="col">Cadastrada em</TableHead><TableHead scope="col" className="text-right">Chaves antigas ativas</TableHead>
            {manageKeys && <TableHead scope="col" className="w-px"><span className="sr-only">Ações</span></TableHead>}
          </TableRow></TableHeader>
          <TableBody>{list.data.map((company) => <TableRow key={company.id} data-state={created === company.id ? "selected" : undefined}>
            <TableCell data-ident className="pl-4 font-mono text-[13px] whitespace-nowrap tabular sm:pl-5">{formatCnpj(company.cnpj)}</TableCell>
            <TableCell>{company.legalName}</TableCell>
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
    <PendingList ids={["edicaoEmpresa", "acessoEmpresa"]} />
  </SettingsLayout>;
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
