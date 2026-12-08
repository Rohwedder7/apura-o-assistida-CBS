import { type FormEvent, useState } from "react";
import { LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { Field, Input, PasswordInput } from "@/components/ui/input";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { Link, navigate, Redirect } from "@/lib/router";
import { AuthLayout } from "@/pages/auth-layout";
import { useRegistrationOpen } from "@/pages/login";

export const MIN_PASSWORD = 10;

export function RegisterPage() {
  const { registerFirstAdmin } = useAuth();
  const open = useRegistrationOpen();
  const [form, setForm] = useState({ name: "", email: "", password: "", confirm: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });

  if (open === false) return <Redirect to="/login" />;
  if (open === undefined) return <div className="p-10"><LoadingState label="Verificando o primeiro acesso" /></div>;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found: Record<string, string> = {};
    if (!form.name.trim()) found.name = "Informe o nome";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email.trim())) found.email = "Informe um e-mail válido";
    if (form.password.length < MIN_PASSWORD) found.password = `Use ao menos ${MIN_PASSWORD} caracteres`;
    if (form.confirm !== form.password) found.confirm = "As senhas não coincidem";
    setErrors(found);
    setFormError(undefined);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      await registerFirstAdmin(form.name.trim(), form.email.trim(), form.password);
      navigate("/", true);
    } catch (failure) {
      if (failure instanceof ApiError) { setErrors(failure.fields); setFormError(failure.message); }
      setBusy(false);
    }
  }

  return <AuthLayout title="Criar administrador" description="Este é o primeiro acesso. A conta criada poderá cadastrar empresas e outros usuários.">
    <form onSubmit={submit} className="grid gap-4" noValidate>
      {formError && !Object.keys(errors).length && <Alert>{formError}</Alert>}
      <Field label="Nome" error={errors.name}>{(props) =>
        <Input {...props} autoComplete="name" autoFocus value={form.name} onChange={set("name")} />}</Field>
      <Field label="E-mail" error={errors.email}>{(props) =>
        <Input {...props} type="email" autoComplete="username" value={form.email} onChange={set("email")} />}</Field>
      <Field label="Senha" hint={`Mínimo de ${MIN_PASSWORD} caracteres.`} error={errors.password}>{(props) =>
        <PasswordInput {...props} autoComplete="new-password" value={form.password} onChange={set("password")} />}</Field>
      <Field label="Confirmar senha" error={errors.confirm}>{(props) =>
        <PasswordInput {...props} autoComplete="new-password" value={form.confirm} onChange={set("confirm")} />}</Field>
      <Button type="submit" size="lg" disabled={busy} className="mt-1 w-full">{busy ? "Criando…" : "Criar administrador"}</Button>
    </form>
    <p className="mt-6 text-sm text-muted-foreground">Já tem conta? <Link to="/login" className="font-medium text-brand underline underline-offset-4">Entrar</Link></p>
  </AuthLayout>;
}
