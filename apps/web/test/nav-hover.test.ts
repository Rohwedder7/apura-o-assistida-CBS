import assert from "node:assert/strict";
import { test } from "node:test";
import { isNavOpen, NAV_CLOSE_DELAY, NAV_HOVER_INITIAL, NAV_OPEN_DELAY, type NavHoverEvent, navHover } from "../src/lib/nav-hover.ts";

// 05G · navegação lateral retrátil: estado puro {pointer, keyboard, dismissed}; aberta = !dismissed && (pointer || keyboard).
const run = (...events: NavHoverEvent[]) => events.reduce(navHover, NAV_HOVER_INITIAL);
const enter: NavHoverEvent = { type: "pointer-enter" };
const open: NavHoverEvent = { type: "pointer-open" };
const close: NavHoverEvent = { type: "pointer-close" };
const tabIn: NavHoverEvent = { type: "focus-enter", visible: true, fromOutside: true };
const tabWithin: NavHoverEvent = { type: "focus-enter", visible: true, fromOutside: false };
const clickFocus: NavHoverEvent = { type: "focus-enter", visible: false, fromOutside: true };
const leaveFocus: NavHoverEvent = { type: "focus-leave" };
const esc: NavHoverEvent = { type: "escape" };

test("começa recolhida e os atrasos são 120 ms para abrir e 250 ms para fechar", () => {
  assert.equal(isNavOpen(NAV_HOVER_INITIAL), false);
  assert.deepEqual(NAV_HOVER_INITIAL, { pointer: false, keyboard: false, dismissed: false });
  assert.equal(NAV_OPEN_DELAY, 120);
  assert.equal(NAV_CLOSE_DELAY, 250);
});

test("ponteiro: só abre quando o atraso de abertura conclui; passagem rápida não abre", () => {
  assert.equal(isNavOpen(run(enter)), false, "entrar sozinho não abre");
  assert.equal(isNavOpen(run(enter, open)), true);
  assert.equal(isNavOpen(run(enter, open, close)), false);
  // Passagem <120 ms: o componente cancela o timer de abertura e só o fechamento chega.
  assert.equal(isNavOpen(run(enter, close)), false);
});

test("teclado: foco visível abre; foco sem :focus-visible (clique) não abre", () => {
  assert.equal(isNavOpen(run(tabIn)), true);
  assert.equal(isNavOpen(run(clickFocus)), false);
  assert.equal(isNavOpen(run(tabIn, leaveFocus)), false);
});

test("Esc recolhe e permanece recolhida com ponteiro parado e com foco tabulando dentro", () => {
  assert.equal(isNavOpen(run(enter, open, esc)), false);
  assert.equal(isNavOpen(run(enter, open, esc, open)), false, "timer de abertura tardio não reabre");
  assert.equal(isNavOpen(run(tabIn, esc)), false);
  assert.equal(isNavOpen(run(tabIn, esc, tabWithin, tabWithin)), false, "Tab dentro não reabre");
});

test("nova entrada do ponteiro ou do foco reabre depois do Esc", () => {
  assert.equal(isNavOpen(run(enter, open, esc, close, enter, open)), true);
  assert.equal(isNavOpen(run(tabIn, esc, leaveFocus, tabIn)), true);
});

test("sair por um gatilho com o outro ativo mantém aberta", () => {
  assert.equal(isNavOpen(run(enter, open, tabIn, close)), true, "teclado mantém");
  assert.equal(isNavOpen(run(enter, open, tabIn, leaveFocus)), true, "ponteiro mantém");
  // Clique num item com o ponteiro sobre o menu: o foco sai para o <main>, o ponteiro continua.
  assert.equal(isNavOpen(run(enter, open, clickFocus, leaveFocus)), true);
});

test("o reducer é puro: não altera o estado recebido", () => {
  const state = { pointer: false, keyboard: false, dismissed: false };
  navHover(state, open);
  assert.deepEqual(state, { pointer: false, keyboard: false, dismissed: false });
});
