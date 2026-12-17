import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/input";
import { confirmationMatches } from "@/lib/receita";

/**
 * Confirmação digitada em <dialog> modal nativo (DESIGN.md §4): foco inicial no campo, Esc e fundo cancelam, o foco
 * volta ao gatilho. A ação só segue com o texto digitado igual ao esperado (o servidor revalida). Botões nomeiam a
 * ação, sem "Sim/Não". `blocked`: a confirmação não pode mais ser enviada (ex.: a configuração mudou; é preciso
 * fechar e abrir de novo), o motivo aparece em `error`.
 */
export function ConfirmTypedDialog({
  open, title, expected, fieldLabel, fieldHint, mismatch, maxLength, inputMode, confirmLabel, busy, blocked = false, error,
  children, onConfirm, onClose,
}: {
  open: boolean; title: string; expected: string; fieldLabel: string; fieldHint?: string; mismatch: string; maxLength: number;
  inputMode?: "numeric" | "text"; confirmLabel: string; busy: boolean; blocked?: boolean; error?: ReactNode; children: ReactNode;
  onConfirm(typed: string): void; onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const [typed, setTyped] = useState("");
  const [fieldError, setFieldError] = useState<string>();
  const headingId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      opener.current = document.activeElement;
      setTyped("");
      setFieldError(undefined);
      element.showModal();
      // O autoFocus do React roda na montagem (antes do showModal); o foco inicial vai ao campo da raiz aqui.
      element.querySelector<HTMLInputElement>("input")?.focus();
    }
    if (!open && element.open) element.close();
  }, [open]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || blocked) return;
    if (!confirmationMatches(typed, expected)) { setFieldError(mismatch); return; }
    setFieldError(undefined);
    onConfirm(typed.trim());
  }

  return <dialog ref={dialog} aria-labelledby={headingId}
    onClose={() => { onClose(); (opener.current as HTMLElement | null)?.focus?.(); }}
    onCancel={(event) => { if (busy) event.preventDefault(); }}
    onClick={(event) => { if (event.target === dialog.current && !busy) dialog.current?.close(); }}
    className="m-auto w-[min(92vw,560px)] max-w-none overscroll-contain rounded-surface border border-regua bg-folha p-0 text-tinta shadow-elev">
    <form noValidate onSubmit={submit} className="grid">
      <div className="flex items-start justify-between gap-3 border-b border-regua px-gutter py-3">
        <h2 id={headingId} className="m-0 text-base font-semibold">{title}</h2>
        <Button type="button" variant="ghost" size="sm" aria-label="Fechar sem enviar" disabled={busy}
          onClick={() => dialog.current?.close()}><X size={18} aria-hidden /></Button>
      </div>
      <div className="grid gap-4 px-gutter py-4">
        {children}
        <Field label={fieldLabel} hint={fieldHint} error={fieldError}>
          {(props) => <Input {...props} value={typed} maxLength={maxLength} inputMode={inputMode} autoComplete="off" autoCapitalize="characters" spellCheck={false}
            className="font-mono" onChange={(event) => setTyped(event.target.value)} disabled={busy || blocked} />}
        </Field>
        {error && <Alert>{error}</Alert>}
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-regua px-gutter py-3">
        <Button type="button" variant="outline" disabled={busy} onClick={() => dialog.current?.close()}>Voltar sem enviar</Button>
        <Button type="submit" disabled={busy || blocked}>{busy ? "Enviando…" : confirmLabel}</Button>
      </div>
    </form>
  </dialog>;
}

/** Confirmação de ação real na Receita (SPEC 06D): a raiz digitada precisa ser a da empresa (422 CONFIRMACAO_DIVERGENTE). */
export function ConfirmRootDialog({ open, title, root, confirmLabel, busy, blocked, error, children, onConfirm, onClose }: {
  open: boolean; title: string; root: string; confirmLabel: string; busy: boolean; blocked?: boolean; error?: ReactNode;
  children: ReactNode; onConfirm(typed: string): void; onClose(): void;
}) {
  return <ConfirmTypedDialog open={open} title={title} expected={root} fieldLabel="Digite a raiz do CNPJ para confirmar"
    fieldHint="8 dígitos, iguais aos da empresa selecionada." mismatch="A raiz digitada não confere com a da empresa selecionada."
    maxLength={8} inputMode="numeric" confirmLabel={confirmLabel} busy={busy} blocked={blocked} error={error}
    onConfirm={onConfirm} onClose={onClose}>{children}</ConfirmTypedDialog>;
}
