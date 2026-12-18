import type { MouseEvent, ReactNode } from "react";
import { Select } from "@/components/ui/input";
import {
  buildRelSearch, changePainelState, changeVisaoState, type Painel, PAINEIS, PAINEL_LABEL, type RelState, restricaoState, RESTRICOES, SECAO_LABEL,
  type Secao, SECOES, SECOES_DEBITOS, secaoState, VISAO_LABEL, type Visao, VISOES,
} from "@/lib/relatorios";
import { cn } from "@/lib/utils";

const PATH = "/relatorios";
const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/** Seletor segmentado (`rounded-pill`, `aria-current="page"`), com quebra de linha; links reais para abrir em nova aba. */
export function Segmented({ label, items, className }: {
  label: string; className?: string; items: { key: string; href: string; current: boolean; onGo(): void; text: ReactNode }[];
}) {
  return <nav aria-label={label} className={className}>
    <ul className="m-0 flex list-none flex-wrap gap-1 rounded-surface border border-regua bg-folha p-1 sm:inline-flex sm:rounded-pill">
      {items.map((item) => <li key={item.key}>
        <a href={item.href} aria-current={item.current ? "page" : undefined}
          onClick={(event) => { if (!plainClick(event)) return; event.preventDefault(); item.onGo(); }}
          className={cn("inline-flex min-h-9 items-center gap-1.5 rounded-pill px-3.5 text-sm font-medium transition-colors pointer-coarse:min-h-11 motion-reduce:transition-none",
            item.current ? "bg-primary text-primary-foreground forced-colors:border-[3px] forced-colors:border-solid" : "text-tinta-2 hover:bg-mesa")}>
          {item.text}
        </a>
      </li>)}
    </ul>
  </nav>;
}

/**
 * SPEC 05K: seções da visão Créditos. ≥768 px seletor segmentado com quebra; abaixo, `Select` rotulado "Seção" (troca
 * ao mudar: só muda o conteúdo abaixo, sem mover o foco). Cada troca é uma entrada de histórico (Voltar restaura).
 */
export function CreditSections({ state, onGo }: { state: RelState; onGo(next: RelState): void }) {
  const atual: Secao = state.secao ?? "documentos";
  return <>
    <label className="grid gap-1 text-[13px] font-medium md:hidden">Seção
      <Select value={atual} onChange={(event) => onGo(secaoState(state, event.target.value as Secao))}>
        {SECOES.map((secao) => <option key={secao} value={secao}>{SECAO_LABEL[secao]}</option>)}
      </Select>
    </label>
    <Segmented label="Seções de créditos" className="hidden md:block" items={SECOES.map((secao) => {
      const next = secaoState(state, secao);
      return { key: secao, href: `${PATH}${buildRelSearch(next)}`, current: atual === secao, onGo: () => onGo(next), text: SECAO_LABEL[secao] };
    })} />
  </>;
}

const RESTRICAO_LABEL: Record<string, string> = {
  credito_suspenso: "Suspenso", credito_inapropriavel: "Inapropriável", credito_prescrito: "Prescrito", credito_inutilizavel: "Inutilizável",
};

/** Restrições: uma por vez (nunca somadas, sem "total indisponível"); inutilizável é da utilização, as outras da apropriação. */
export function RestricaoPicker({ state, onGo }: { state: RelState; onGo(next: RelState): void }) {
  return <div className="grid gap-2 rounded-surface border border-regua bg-folha px-gutter py-2.5">
    <Segmented label="Restrição exibida" items={RESTRICOES.map((id) => {
      const next = restricaoState(state, id);
      return { key: id, href: `${PATH}${buildRelSearch(next)}`, current: state.indicador === id, onGo: () => onGo(next), text: RESTRICAO_LABEL[id] };
    })} />
    <p className="m-0 max-w-[70ch] text-[13px] text-muted-foreground">
      Uma restrição por vez: as quatro não são somadas entre si. Suspenso, inapropriável e prescrito vêm da apropriação; inutilizável, da utilização.
      Só documentos com valor positivo.
    </p>
  </div>;
}

const VISAO_CURTA: Record<Visao | Painel, string> = {
  creditos: VISAO_LABEL.creditos, debitos: VISAO_LABEL.debitos, saldo: "Saldo", conciliacao: "Conciliação", ...PAINEL_LABEL,
};
const visaoAtual = (state: RelState): Visao | Painel => state.painel ?? state.visao;
const proxima = (state: RelState, key: Visao | Painel) =>
  (PAINEIS as readonly string[]).includes(key) ? changePainelState(state, key as Painel) : changeVisaoState(state, key as Visao);

/**
 * SPEC 05L: visões (Créditos | Débitos | Saldo | Conciliação | Caixa | APIs). ≥768 px seletor segmentado com quebra;
 * abaixo, `Select` rotulado "Visão". Cada troca é uma entrada de histórico (Voltar restaura).
 */
export function VisaoPicker({ state, onGo }: { state: RelState; onGo(next: RelState): void }) {
  const atual = visaoAtual(state);
  const chaves = [...VISOES, ...PAINEIS] as (Visao | Painel)[];
  return <>
    <label className="grid gap-1 text-[13px] font-medium md:hidden">Visão
      <Select value={atual} onChange={(event) => onGo(proxima(state, event.target.value as Visao | Painel))}>
        {chaves.map((key) => <option key={key} value={key}>{VISAO_CURTA[key]}</option>)}
      </Select>
    </label>
    <Segmented label="Visões" className="hidden md:block" items={chaves.map((key) => {
      const next = proxima(state, key);
      return { key, href: `${PATH}${buildRelSearch(next)}`, current: atual === key, onGo: () => onGo(next), text: VISAO_CURTA[key] };
    })} />
  </>;
}

/** SPEC 05L: seções da visão Débitos (Documentos | Composição), mesmo padrão das seções de Créditos. */
export function DebitSections({ state, onGo }: { state: RelState; onGo(next: RelState): void }) {
  const atual: Secao = state.secao ?? "documentos";
  return <>
    <label className="grid gap-1 text-[13px] font-medium md:hidden">Seção
      <Select value={atual} onChange={(event) => onGo(secaoState(state, event.target.value as Secao))}>
        {SECOES_DEBITOS.map((secao) => <option key={secao} value={secao}>{SECAO_LABEL[secao]}</option>)}
      </Select>
    </label>
    <Segmented label="Seções de débitos" className="hidden md:block" items={SECOES_DEBITOS.map((secao) => {
      const next = secaoState(state, secao);
      return { key: secao, href: `${PATH}${buildRelSearch(next)}`, current: atual === secao, onGo: () => onGo(next), text: SECAO_LABEL[secao] };
    })} />
  </>;
}
