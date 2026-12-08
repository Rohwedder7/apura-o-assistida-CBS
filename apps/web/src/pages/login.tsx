import { type FormEvent, useEffect, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { Field, Input, PasswordInput } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { takeReturnPath } from "@/lib/return-path";
import { Link, navigate } from "@/lib/router";
import { AuthLayout } from "@/pages/auth-layout";

export function useRegistrationOpen(): boolean | undefined {
  const [open, setOpen] = useState<boolean>();
  useEffect(() => {
    const controller = new AbortController();
    api("GET", "/auth/bootstrap", z.object({ registrationOpen: z.boolean() }), undefined, controller.signal)
      .then((result) => setOpen(result.registrationOpen))
      .catch(() => { if (!controller.signal.aborted) setOpen(false); });
    return () => controller.abort();
  }, []);
  return open;
}

export function LoginPage() {
  const { login } = useAuth();
  const registrationOpen = useRegistrationOpen();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      await login(email, password);
      navigate(takeReturnPath() ?? "/", true);
    } catch (failure) {
      setPassword("");
      setError(failure instanceof ApiError ? failure.message : "Não foi possível entrar.");
      setBusy(false);
    }
  }

  return <AuthLayout title="Entrar" description="Acesse com o e-mail e a senha cadastrados.">
    <form onSubmit={submit} className="grid gap-4" noValidate>
      {error && <Alert>{error}</Alert>}
      <Field label="E-mail">{(props) =>
        <Input {...props} type="email" autoComplete="username" required autoFocus value={email}
          onChange={(event) => setEmail(event.target.value)} placeholder="voce@empresa.com.br" />}</Field>
      <Field label="Senha">{(props) =>
        <PasswordInput {...props} autoComplete="current-password" required value={password}
          onChange={(event) => setPassword(event.target.value)} />}</Field>
      <Button type="submit" size="lg" disabled={busy || !email || !password} className="mt-1 w-full">{busy ? "Entrando…" : "Entrar"}</Button>
    </form>
    {registrationOpen
      ? <p className="mt-6 text-sm text-muted-foreground">Primeiro acesso? <Link to="/registro" className="font-medium text-brand underline underline-offset-4">Criar o administrador</Link></p>
      : <p className="mt-6 text-sm text-muted-foreground">Não tem acesso? Peça a um administrador para criar o seu usuário.</p>}
  </AuthLayout>;
}
