/**
 * Navegação lateral retrátil (05G): estado puro, sem DOM, timers nem armazenamento.
 * - `pointer`: ponteiro de mouse/caneta sobre o menu há pelo menos NAV_OPEN_DELAY (o componente agenda `pointer-open`);
 *   `pointer-close` chega NAV_CLOSE_DELAY depois de sair. Toque é ignorado pelo componente.
 * - `keyboard`: foco com `:focus-visible` dentro do menu (clique não conta).
 * - `dismissed`: Esc recolhe sem mover ponteiro nem foco e só nova entrada do ponteiro ou do foco reabre (WCAG 1.4.13).
 */
export type NavHoverState = Readonly<{ pointer: boolean; keyboard: boolean; dismissed: boolean }>;
export type NavHoverEvent =
  | { type: "pointer-enter" }
  | { type: "pointer-open" }
  | { type: "pointer-close" }
  | { type: "focus-enter"; visible: boolean; fromOutside: boolean }
  | { type: "focus-leave" }
  | { type: "escape" };

export const NAV_HOVER_INITIAL: NavHoverState = Object.freeze({ pointer: false, keyboard: false, dismissed: false });
export const NAV_OPEN_DELAY = 120;
export const NAV_CLOSE_DELAY = 250;

export function navHover(state: NavHoverState, event: NavHoverEvent): NavHoverState {
  switch (event.type) {
    case "pointer-enter": return { ...state, dismissed: false };
    case "pointer-open": return { ...state, pointer: true };
    case "pointer-close": return { ...state, pointer: false };
    case "focus-enter": return {
      ...state, keyboard: state.keyboard || event.visible, dismissed: event.fromOutside ? false : state.dismissed,
    };
    case "focus-leave": return { ...state, keyboard: false };
    case "escape": return { ...state, dismissed: true };
  }
}

export function isNavOpen(state: NavHoverState): boolean {
  return !state.dismissed && (state.pointer || state.keyboard);
}
