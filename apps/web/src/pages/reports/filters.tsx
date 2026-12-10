import { type FormEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/input";
import { formatPa } from "@/lib/demo";
import { normalizeCnpj } from "@/lib/format";
import {
  type Escopos, firstInvalidField, hasFilters, type Operacao, type RelFilters, type RelState, SITUACOES_APROPRIACAO, SITUACOES_APURACAO, situacaoLabel,
} from "@/lib/relatorios";
import { mergeScopeOptions } from "@/lib/url-state";

const OPERACAO_FIXA: Partial<Record<RelState["visao"], string>> = {
  creditos: "Entradas (créditos, fornecedor)", debitos: "Saídas (débitos, cliente)",
};
const PARCEIRO = /^[0-9A-Z]{1,14}$/;
const CHAVE = /^[A-Za-z0-9._:-]{1,100}$/;
const NOTA = /^[0-9]{1,9}$/;

/**
 * Filtros da visão. Aplicar é explícito (botão), para que trocar uma opção com o teclado não mude o contexto (WCAG 3.2.2).
 * Matriz e PA vêm de /escopos; o valor fora do formato é recusado aqui com texto, sem ecoar no servidor.
 */
export function ReportFilters({ state, escopos, escoposFailed, onApply, onClear }: {
  state: RelState; escopos?: Escopos; escoposFailed: boolean;
  onApply(filters: RelFilters & { raiz: string; pa: string }): void; onClear(): void;
}) {
  const [raiz, setRaiz] = useState(state.raiz);
  const [pa, setPa] = useState(state.pa);
  const [operacao, setOperacao] = useState<string>(state.operacao ?? "");
  const [parceiro, setParceiro] = useState(state.parceiro ?? "");
  const [chave, setChave] = useState(state.chave ?? "");
  const [nota, setNota] = useState(state.nota ?? "");
  const [situacao, setSituacao] = useState(state.situacao ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const form = useRef<HTMLFormElement>(null);

  const matrizes = mergeScopeOptions((escopos?.matrizes ?? []).map((item) => item.baseCnpj), [state.raiz]);
  const pas = mergeScopeOptions(escopos?.matrizes.find((item) => item.baseCnpj === raiz)?.pas ?? [], raiz === state.raiz ? [state.pa] : []);
  const fixa = OPERACAO_FIXA[state.visao];
  const efetiva = state.visao === "creditos" ? "entrada" : state.visao === "debitos" ? "saida" : operacao;
  const situacoes = [...SITUACOES_APURACAO, ...(efetiva === "saida" ? [] : SITUACOES_APROPRIACAO)];

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const cnpj = normalizeCnpj(parceiro);
    const next: Record<string, string> = {};
    if (cnpj && !PARCEIRO.test(cnpj)) next.parceiro = "Use até 14 letras maiúsculas ou dígitos do CNPJ.";
    if (chave.trim() && !CHAVE.test(chave.trim())) next.chave = "Use letras, dígitos, ponto, dois-pontos, hífen ou sublinhado.";
    if (nota.trim() && !NOTA.test(nota.trim())) next.nota = "Use de 1 a 9 dígitos.";
    setErrors(next);
    const invalid = firstInvalidField(next);
    if (invalid) {
      // Foco no primeiro campo inválido, já com a mensagem associada (SPEC 05I, P2).
      window.requestAnimationFrame(() => form.current?.querySelector<HTMLInputElement>(`[name="${invalid}"]`)?.focus());
      return;
    }
    const selectedPa = pas.includes(pa) ? pa : (pas[0] ?? pa);
    onApply({
      raiz, pa: selectedPa, operacao: fixa ? undefined : (operacao || undefined) as Operacao | undefined,
      parceiro: cnpj || undefined, chave: chave.trim() || undefined, nota: nota.trim() || undefined,
      situacao: situacao && situacoes.includes(situacao as never) ? situacao : undefined,
    });
  };

  return <Panel title="Filtros" headingId="filtros-heading" bodyClassName="p-0"
    description="Os filtros valem para os indicadores e para a lista. Aplicar mantém a visão e o indicador selecionados.">
    <form ref={form} noValidate onSubmit={submit} aria-labelledby="filtros-heading" className="grid gap-3 px-gutter py-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Matriz (raiz do CNPJ)" hint={escoposFailed ? "Escopos indisponíveis agora; só a matriz atual está listada." : undefined}>
          {(props) => <Select {...props} name="raiz" value={raiz} className="font-mono"
            onChange={(event) => { setRaiz(event.target.value); setPa(""); }}>
            {matrizes.map((value) => <option key={value} value={value}>{value}</option>)}
          </Select>}
        </Field>
        <Field label="Período de apuração (PA)">
          {(props) => <Select {...props} name="pa" value={pas.includes(pa) ? pa : (pas[0] ?? "")} className="tabular" onChange={(event) => setPa(event.target.value)}>
            {pas.map((value) => <option key={value} value={value}>{formatPa(value)}</option>)}
          </Select>}
        </Field>
        {fixa
          ? <div className="grid gap-1.5"><span className="text-sm font-medium">Operação</span><p className="m-0 flex min-h-9 items-center text-sm text-tinta-2">{fixa}</p></div>
          : <Field label="Operação">
              {(props) => <Select {...props} name="operacao" value={operacao} onChange={(event) => setOperacao(event.target.value)}>
                <option value="">Entradas e saídas</option>
                <option value="entrada">Entradas (créditos, fornecedor)</option>
                <option value="saida">Saídas (débitos, cliente)</option>
              </Select>}
            </Field>}
        <Field label="Situação">
          {(props) => <Select {...props} name="situacao" value={situacao} onChange={(event) => setSituacao(event.target.value)}>
            <option value="">Todas</option>
            {situacoes.map((value) => <option key={value} value={value}>{situacaoLabel(value)}</option>)}
          </Select>}
        </Field>
        <Field label="Parceiro (CNPJ)" hint="Trecho do CNPJ do fornecedor ou cliente." error={errors.parceiro}>
          {(props) => <Input {...props} name="parceiro" value={parceiro} autoComplete="off" spellCheck={false} className="font-mono"
            onChange={(event) => setParceiro(event.target.value)} />}
        </Field>
        <Field label="Chave de acesso" hint="Trecho da chave." error={errors.chave}>
          {(props) => <Input {...props} name="chave" value={chave} autoComplete="off" spellCheck={false} className="font-mono"
            onChange={(event) => setChave(event.target.value)} />}
        </Field>
        <Field label="Número da nota" error={errors.nota}>
          {(props) => <Input {...props} name="nota" value={nota} inputMode="numeric" autoComplete="off" className="tabular"
            onChange={(event) => setNota(event.target.value)} />}
        </Field>
        <div className="flex flex-wrap items-end gap-2 lg:pb-px">
          <Button type="submit">Aplicar filtros</Button>
          {hasFilters(state) && <Button variant="ghost" onClick={onClear}>Limpar filtros</Button>}
        </div>
      </div>
    </form>
  </Panel>;
}
