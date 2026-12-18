import { type FormEvent, type MouseEvent, useRef, useState } from "react";
import { KeyRound, UserPlus } from "lucide-react";
import { z } from "zod";
import { EmptyState, ErrorState, LoadingState, PendingList } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge, Panel } from "@/components/ui/card";
import { Field, Input, PasswordInput, Select } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatRaiz } from "@/lib/acessos";
import { api, ApiError, papelLabel, roleLabel, roleSchema, type User, userSchema } from "@/lib/api";
import { useResource } from "@/lib/use-resource";
import { MIN_PASSWORD } from "@/pages/register";
import { AccessDialog } from "./access-dialog";
import { SettingsLayout } from "./layout";

/** SPEC 06A: coluna "Empresas" (raiz · papel), sem cor como único indicador. */
function Empresas({ user }: { user: User }) {
  if (user.acessos.length === 0) return <span className="text-[13px] text-muted-foreground">Nenhuma empresa</span>;
  return <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label={`Empresas de ${user.name}`}>
    {user.acessos.map((acesso) => <li key={acesso.baseCnpj}>
      <Badge tone={acesso.papel === "OPERACAO" ? "info" : "neutral"}>
        <span className="font-mono tabular-nums">{formatRaiz(acesso.baseCnpj)}</span> · {papelLabel[acesso.papel]}
      </Badge>
    </li>)}
  </ul>;
}

export default function UsersPage() {
  const users = useResource((signal) => api("GET", "/users", z.array(userSchema), undefined, signal), []);
  const [form, setForm] = useState({ name: "", email: "", password: "", role: "OPERADOR" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [accessFor, setAccessFor] = useState<User>();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const openAccess = (user: User, event: MouseEvent<HTMLButtonElement>) => { trigger.current = event.currentTarget; setAccessFor(user); };
  const closeAccess = () => { setAccessFor(undefined); window.setTimeout(() => trigger.current?.focus(), 0); };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found: Record<string, string> = {};
    if (!form.name.trim()) found.name = "Informe o nome";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email.trim())) found.email = "Informe um e-mail válido";
    if (form.password.length < MIN_PASSWORD) found.password = `Use ao menos ${MIN_PASSWORD} caracteres`;
    setErrors(found); setFormError(undefined); setDone(undefined);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const created = await api("POST", "/users", userSchema, {
        name: form.name.trim(), email: form.email.trim(), password: form.password, role: roleSchema.parse(form.role),
      });
      users.setData((current) => [...(current ?? []), created]);
      setForm({ name: "", email: "", password: "", role: form.role });
      setDone(`Usuário ${created.name} criado. Informe a senha inicial a essa pessoa por um canal seguro.`);
    } catch (failure) {
      if (failure instanceof ApiError) { setErrors(failure.fields); setFormError(failure.message); }
      else setFormError("Não foi possível criar o usuário.");
    } finally { setBusy(false); }
  }

  return <SettingsLayout title="Usuários"
    description="Acessos da equipe. Administradores gerenciam empresas, credenciais e usuários; cada pessoa só vê as empresas liberadas a ela (Leitura ou Operação), inclusive administradores.">
    <Panel title="Registrar usuário" headingId="registrar-usuario-heading">
      <form onSubmit={submit} noValidate autoComplete="off" className="grid gap-4 md:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_11rem_auto] xl:items-start">
        <Field label="Nome" error={errors.name}>{(props) =>
          <Input {...props} value={form.name} maxLength={120} onChange={(event) => setForm({ ...form, name: event.target.value })} />}</Field>
        <Field label="E-mail" error={errors.email}>{(props) =>
          <Input {...props} type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} />}</Field>
        <Field label="Senha inicial" hint={`Mínimo de ${MIN_PASSWORD} caracteres.`} error={errors.password}>{(props) =>
          <PasswordInput {...props} autoComplete="new-password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} />}</Field>
        <Field label="Perfil">{(props) =>
          <Select {...props} value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })}>
            <option value="OPERADOR">Operador</option><option value="ADMIN">Administrador</option></Select>}</Field>
        <Button type="submit" disabled={busy} className="xl:mt-[1.65rem]"><UserPlus size={16} aria-hidden />{busy ? "Salvando…" : "Registrar"}</Button>
      </form>
      {formError && !errors.name && !errors.email && !errors.password && <Alert className="mt-4">{formError}</Alert>}
      {done && <Alert tone="success" className="mt-4">{done}</Alert>}
    </Panel>
    <Panel title="Usuários cadastrados" headingId="usuarios-heading" bodyClassName="p-0"
      description={users.data ? `${users.data.length} usuário(s)` : undefined}>
      {users.loading && !users.data && <LoadingState label="Carregando usuários" className="p-gutter" />}
      {users.error && <ErrorState error={users.error} onRetry={users.retry} embedded />}
      {/* Só depois da lista carregada: o estado restrito (06C) e o erro continuam tendo precedência. */}
      {users.data && users.data.length === 0 && <EmptyState embedded title="Nenhum usuário cadastrado">
        Use o formulário acima para registrar o primeiro acesso da equipe.
      </EmptyState>}
      {users.data && users.data.length > 0 && <div className="overflow-x-auto rounded-b-[calc(var(--radius-surface)-1px)]" tabIndex={0} role="region" aria-label="Tabela de usuários">
        <Table className="min-w-[860px]">
          <TableHeader><TableRow className="hover:bg-transparent">
            <TableHead scope="col" className="pl-4 sm:pl-5">Nome</TableHead><TableHead scope="col">E-mail</TableHead>
            <TableHead scope="col">Perfil</TableHead><TableHead scope="col">Situação</TableHead>
            <TableHead scope="col">Empresas</TableHead><TableHead scope="col" className="pr-4 sm:pr-5"><span className="sr-only">Ações</span></TableHead>
          </TableRow></TableHeader>
          <TableBody>{users.data.map((user) => <TableRow key={user.id}>
            <TableCell className="pl-4 sm:pl-5">{user.name}</TableCell><TableCell className="break-all">{user.email}</TableCell>
            <TableCell><Badge tone={user.role === "ADMIN" ? "info" : "neutral"}>{roleLabel[user.role]}</Badge></TableCell>
            <TableCell>{user.active ? <Badge tone="success">Ativo</Badge> : <Badge tone="neutral">Inativo</Badge>}</TableCell>
            <TableCell><Empresas user={user} /></TableCell>
            <TableCell className="pr-4 text-right sm:pr-5">
              <Button variant="outline" size="sm" onClick={(event) => openAccess(user, event)} aria-haspopup="dialog">
                <KeyRound size={14} aria-hidden />Gerenciar acesso<span className="sr-only"> de {user.name}</span>
              </Button>
            </TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>}
    </Panel>
    <AccessDialog user={accessFor} open={Boolean(accessFor)} onDismiss={closeAccess} onSaved={users.retry} />
    <PendingList ids={["perfis", "edicaoUsuario", "auditoria"]} />
  </SettingsLayout>;
}
