import type { InputHTMLAttributes, LabelHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { useId, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";

// Erro: borda de 2 px --destructive com recuo esquerdo compensado (o texto não salta); o texto em Field é o indicador não cromático.
const control = "h-9 w-full rounded-control border border-input bg-folha pointer-coarse:min-h-11 px-3 text-sm text-foreground placeholder:text-muted-foreground" +
  " aria-[invalid=true]:border-2 aria-[invalid=true]:border-destructive aria-[invalid=true]:pl-[calc(0.75rem-1px)]" +
  " disabled:cursor-not-allowed disabled:opacity-55";

export function Label({ className, ...props }: LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("text-sm font-medium text-foreground", className)} {...props} />;
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(control, className)} {...props} />;
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(control, "pr-8", className)} {...props} />;
}

/** Texto de várias linhas: mesmas regras de campo do `Input`; a pessoa pode aumentar a altura. */
export function Textarea({ className, rows = 3, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={rows} className={cn(control, "h-auto resize-y py-2", className)} {...props} />;
}

/** Campo com rótulo, dica e erro ligados por aria-describedby. */
export function Field({ label, hint, error, children }: {
  label: string; hint?: string; error?: string;
  children: (props: { id: string; "aria-invalid": boolean; "aria-describedby"?: string }) => ReactNode;
}) {
  const id = useId();
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  return <div className="grid gap-1.5">
    <Label htmlFor={id}>{label}</Label>
    {children({ id, "aria-invalid": Boolean(error), "aria-describedby": describedBy })}
    {hint && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
    {error && <p id={`${id}-error`} className="text-xs font-medium text-destructive">{error}</p>}
  </div>;
}

export function PasswordInput({ className, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const [shown, setShown] = useState(false);
  return <div className="relative">
    <Input className={cn("pr-11", className)} type={shown ? "text" : "password"} {...props} />
    <button type="button" aria-pressed={shown} aria-label={shown ? "Ocultar senha" : "Mostrar senha"}
      onClick={() => setShown((value) => !value)}
      className="absolute inset-y-0 right-0 grid w-11 cursor-pointer place-items-center rounded-r-control text-muted-foreground hover:text-foreground">
      {shown ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
    </button>
  </div>;
}
