import type { ButtonHTMLAttributes, Ref } from "react";
import { cn } from "@/lib/utils";

const variants = {
  default: "bg-primary text-primary-foreground hover:bg-primary-hover",
  outline: "border border-input bg-folha text-foreground hover:bg-mesa",
  ghost: "text-foreground hover:bg-tinta/[.06]",
  destructive: "bg-destructive text-white hover:bg-destructive-hover",
} as const;
const sizes = { default: "h-9 px-3.5 text-sm", sm: "h-8 px-2.5 text-[13px]", lg: "h-10 px-4 text-sm" } as const;

export const buttonClass = (variant: keyof typeof variants = "default", size: keyof typeof sizes = "default") => cn(
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-control font-medium whitespace-nowrap transition-colors cursor-pointer",
  // Alvo ≥44 px em ponteiro grosso (também na largura, para botão só com ícone); borda em alto contraste para o preenchido não virar texto solto.
  "pointer-coarse:min-h-11 pointer-coarse:min-w-11 forced-colors:border disabled:pointer-events-none disabled:opacity-55 aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
  variants[variant], sizes[size],
);

export function Button({ className, variant = "default", size = "default", type = "button", ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof variants; size?: keyof typeof sizes; ref?: Ref<HTMLButtonElement> }) {
  return <button type={type} className={cn(buttonClass(variant, size), className)} {...props} />;
}
