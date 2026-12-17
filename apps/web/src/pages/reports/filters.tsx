import { type FormEvent, useRef, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/input";
import { formatPa } from "@/lib/demo";
import { normalizeCnpj } from "@/lib/format";
import {
  ADVANCED_KEYS, COLUMN_LABEL, countFilters, type Escopos, firstInvalidField, hasFilters, type Operacao, type RelFilters, type RelState,
  type Resumo, SITUACOES_APROPRIACAO, SITUACOES_APURACAO, situacaoLabel, VALUE_COLUMNS,
} from "@/lib/relatorios";
import { mergeScopeOptions } from "@/lib/url-state";
import { cn } from "@/lib/utils";

const PARCEIRO = /^[0-9A-Z]{1,14}$/;
const CHAVE = /^[A-Za-z0-9._:-]{1,100}$/;
const NOTA = /^[0-9]{1,9}$/;
const SERIE = /^\d{1,3}$/;
const DECIMAL = /^-?\d{1,13}([.,]\d{1,2})?$/;
const MOBILE_KEYS = ["situacao", "parceiro", "chave", ...ADVANCED_KEYS] as const;

/** "1.234,56" ou "1234.56" -> "1234.56" (o servidor valida de novo; nunca Number). */
const toDecimal = (text: string) => {
  const raw = text.trim().replace(/\s/g, "");
  if (!raw) return "";
  const normalized = raw.includes(",") ? raw.replace(/\./g, "").replace(",", ".") : raw;
  return normalized;
};

/**
 * Barra de filtros (SPEC 05J): [Matriz][PA][Situação][Parceiro][Chave][Mais filtros (n)][Aplicar][Limpar]. Aplicar é
 * explícito (WCAG 3.2.2). Em 390 px, Matriz e PA ficam visíveis e o resto em "Filtros (n)". Validação de formato aqui
 * (com foco no primeiro inválido); regra e incoerência, no servidor.
 */
export function ReportFilters({ state, escopos, escoposFailed, opcoes, onApply, onClear }: {
  state: RelState; escopos?: Escopos; escoposFailed: boolean; opcoes?: Resumo["opcoes"];
  onApply(filters: RelFilters & { raiz: string; pa: string }): void; onClear(): void;
}) {
  const [raiz, setRaiz] = useState(state.raiz);
  const [pa, setPa] = useState(state.pa);
  const [values, setValues] = useState<Record<string, string>>(() => ({
    operacao: state.operacao ?? "", parceiro: state.parceiro ?? "", chave: state.chave ?? "", nota: state.nota ?? "", situacao: state.situacao ?? "",
    origem: state.origem ?? "", modelo: state.modelo ?? "", serie: state.serie ?? "", valorCampo: state.valorCampo ?? "",
    valorMin: state.valorMin?.replace(".", ",") ?? "", valorMax: state.valorMax?.replace(".", ",") ?? "",
    emissaoDe: state.emissaoDe ?? "", emissaoAte: state.emissaoAte ?? "", atualizacaoDe: state.atualizacaoDe ?? "", atualizacaoAte: state.atualizacaoAte ?? "",
  }));
  const advancedCount = countFilters(state, ADVANCED_KEYS);
  const [expanded, setExpanded] = useState(advancedCount > 0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const form = useRef<HTMLFormElement>(null);
  const set = (name: string) => (event: { target: { value: string } }) => setValues((prev) => ({ ...prev, [name]: event.target.value }));

  const matrizes = mergeScopeOptions((escopos?.matrizes ?? []).map((item) => item.baseCnpj), [state.raiz]);
  const pas = mergeScopeOptions(escopos?.matrizes.find((item) => item.baseCnpj === raiz)?.pas ?? [], raiz === state.raiz ? [state.pa] : []);
  const forcada = state.visao === "creditos" ? "entrada" : state.visao === "debitos" ? "saida" : undefined;
  const efetiva = forcada ?? values.operacao;
  const situacoes = [...SITUACOES_APURACAO, ...(efetiva === "saida" ? [] : SITUACOES_APROPRIACAO)];
  const origens = mergeScopeOptions((opcoes?.origens ?? []).map(String), [state.origem]);
  const modelos = mergeScopeOptions((opcoes?.modelos ?? []).map(String), [state.modelo]);
  const mobileCount = countFilters(state, MOBILE_KEYS);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const cnpj = normalizeCnpj(values.parceiro);
    const chave = values.chave.trim();
    const nota = values.nota.trim();
    const serie = values.serie.trim();
    const valorMin = toDecimal(values.valorMin);
    const valorMax = toDecimal(values.valorMax);
    const next: Record<string, string> = {};
    if (cnpj && !PARCEIRO.test(cnpj)) next.parceiro = "Use até 14 letras maiúsculas ou dígitos do CNPJ.";
    if (chave && !CHAVE.test(chave)) next.chave = "Use letras, dígitos, ponto, dois-pontos, hífen ou sublinhado.";
    if (nota && !NOTA.test(nota)) next.nota = "Use de 1 a 9 dígitos.";
    if (serie && !SERIE.test(serie)) next.serie = "Use de 1 a 3 dígitos.";
    if (valorMin && !DECIMAL.test(valorMin)) next.valorMin = "Use um valor como 1234,56.";
    if (valorMax && !DECIMAL.test(valorMax)) next.valorMax = "Use um valor como 1234,56.";
    if ((valorMin || valorMax) && !values.valorCampo) next.valorMin = "Escolha a coluna do valor.";
    if (!next.valorMin && !next.valorMax && valorMin && valorMax && compareDecimal(valorMin, valorMax) > 0) next.valorMax = "O máximo deve ser maior ou igual ao mínimo.";
    if (values.emissaoDe && values.emissaoAte && values.emissaoDe > values.emissaoAte) next.emissaoAte = "A data final deve ser igual ou posterior à inicial.";
    if (values.atualizacaoDe && values.atualizacaoAte && values.atualizacaoDe > values.atualizacaoAte) next.atualizacaoAte = "A data final deve ser igual ou posterior à inicial.";
    setErrors(next);
    const invalid = firstInvalidField(next);
    if (invalid) {
      if (!["parceiro", "chave"].includes(invalid)) setExpanded(true);
      window.requestAnimationFrame(() => form.current?.querySelector<HTMLInputElement>(`[name="${invalid}"]`)?.focus());
      return;
    }
    const opt = (value: string) => value || undefined;
    onApply({
      raiz, pa: pas.includes(pa) ? pa : (pas[0] ?? pa),
      operacao: forcada ? undefined : (opt(values.operacao) as Operacao | undefined),
      parceiro: opt(cnpj), chave: opt(chave), nota: opt(nota),
      situacao: values.situacao && situacoes.includes(values.situacao as never) ? values.situacao : undefined,
      origem: opt(values.origem), modelo: opt(values.modelo), serie: opt(serie),
      valorCampo: valorMin || valorMax ? opt(values.valorCampo) : undefined, valorMin: opt(valorMin), valorMax: opt(valorMax),
      emissaoDe: opt(values.emissaoDe), emissaoAte: opt(values.emissaoAte), atualizacaoDe: opt(values.atualizacaoDe), atualizacaoAte: opt(values.atualizacaoAte),
    });
  };

  const secondary = expanded ? "grid" : "hidden md:grid";
  return <section aria-labelledby="filtros-heading" className="rounded-surface border border-regua bg-folha">
    <h2 id="filtros-heading" className="sr-only">Filtros</h2>
    <form ref={form} noValidate onSubmit={submit} aria-labelledby="filtros-heading" className="grid gap-3 px-gutter py-3">
      <div className="grid grid-cols-2 items-end gap-3 xl:grid-cols-[repeat(5,minmax(0,1fr))_auto]">
        <Field label="Matriz (raiz do CNPJ)" hint={escoposFailed ? "Escopos indisponíveis; só a matriz atual está listada." : undefined}>
          {(props) => <Select {...props} name="raiz" value={raiz} className="font-mono" onChange={(event) => { setRaiz(event.target.value); setPa(""); }}>
            {matrizes.map((value) => <option key={value} value={value}>{value}</option>)}
          </Select>}
        </Field>
        <Field label="Período (PA)">
          {(props) => <Select {...props} name="pa" value={pas.includes(pa) ? pa : (pas[0] ?? "")} className="tabular" onChange={(event) => setPa(event.target.value)}>
            {pas.map((value) => <option key={value} value={value}>{formatPa(value)}</option>)}
          </Select>}
        </Field>
        <div className={cn("col-span-2 items-end gap-3 md:grid-cols-2 xl:col-span-3 xl:grid-cols-3", secondary)}>
          <Field label="Situação">
            {(props) => <Select {...props} name="situacao" value={values.situacao} onChange={set("situacao")}>
              <option value="">Todas</option>
              {situacoes.map((value) => <option key={value} value={value}>{situacaoLabel(value)}</option>)}
            </Select>}
          </Field>
          <Field label="Parceiro (CNPJ)" error={errors.parceiro}>
            {(props) => <Input {...props} name="parceiro" value={values.parceiro} placeholder="Trecho do CNPJ" autoComplete="off" spellCheck={false} className="font-mono" onChange={set("parceiro")} />}
          </Field>
          <Field label="Chave de acesso" error={errors.chave}>
            {(props) => <Input {...props} name="chave" value={values.chave} placeholder="Trecho da chave" autoComplete="off" spellCheck={false} className="font-mono" onChange={set("chave")} />}
          </Field>
        </div>
        <div className="col-span-2 flex flex-wrap items-center gap-2 xl:col-span-1">
          <Button variant="outline" className="md:hidden" aria-expanded={expanded} aria-controls="filtros-extras" onClick={() => setExpanded((v) => !v)}>
            <SlidersHorizontal size={14} aria-hidden />Filtros{mobileCount > 0 && <span className="tabular"> ({mobileCount})</span>}
          </Button>
          <Button variant="outline" className="hidden md:inline-flex" aria-expanded={expanded} aria-controls="filtros-extras" onClick={() => setExpanded((v) => !v)}>
            <SlidersHorizontal size={14} aria-hidden />Mais filtros{advancedCount > 0 && <span className="tabular"> ({advancedCount})</span>}
          </Button>
          <Button type="submit">Aplicar</Button>
          {hasFilters(state) && <Button variant="ghost" onClick={onClear}>Limpar</Button>}
        </div>
      </div>
      <fieldset id="filtros-extras" hidden={!expanded} className="m-0 grid min-w-0 gap-3 border-0 border-t border-regua p-0 pt-3 sm:grid-cols-2 lg:grid-cols-4">
        <legend className="sr-only">Mais filtros</legend>
        {forcada
          ? <div className="grid gap-1.5"><span className="text-sm font-medium">Operação</span><p className="m-0 flex min-h-9 items-center text-sm text-tinta-2">{forcada === "entrada" ? "Entradas (créditos, fornecedor)" : "Saídas (débitos, cliente)"}</p></div>
          : <Field label="Operação">
              {(props) => <Select {...props} name="operacao" value={values.operacao} onChange={set("operacao")}>
                <option value="">Entradas e saídas</option><option value="entrada">Entradas (créditos, fornecedor)</option><option value="saida">Saídas (débitos, cliente)</option>
              </Select>}
            </Field>}
        <Field label="Número da nota" error={errors.nota}>
          {(props) => <Input {...props} name="nota" value={values.nota} inputMode="numeric" autoComplete="off" className="tabular" onChange={set("nota")} />}
        </Field>
        <Field label="Origem (Receita)">
          {(props) => <Select {...props} name="origem" value={values.origem} onChange={set("origem")}>
            <option value="">Todas</option>{origens.map((value) => <option key={value} value={value}>{value}</option>)}
          </Select>}
        </Field>
        <Field label="Modelo (Receita)">
          {(props) => <Select {...props} name="modelo" value={values.modelo} onChange={set("modelo")}>
            <option value="">Todos</option>{modelos.map((value) => <option key={value} value={value}>{value}</option>)}
          </Select>}
        </Field>
        <Field label="Série (da chave)" error={errors.serie}>
          {(props) => <Input {...props} name="serie" value={values.serie} inputMode="numeric" autoComplete="off" className="tabular" list="series-opcoes" onChange={set("serie")} />}
        </Field>
        <datalist id="series-opcoes">{(opcoes?.series ?? []).map((value) => <option key={value} value={value} />)}</datalist>
        <Field label="Valor na coluna">
          {(props) => <Select {...props} name="valorCampo" value={values.valorCampo} onChange={set("valorCampo")}>
            <option value="">Escolha a coluna</option>{VALUE_COLUMNS[state.visao].map((value) => <option key={value} value={value}>{COLUMN_LABEL[value]}</option>)}
          </Select>}
        </Field>
        <Field label="Valor mínimo" error={errors.valorMin}>
          {(props) => <Input {...props} name="valorMin" value={values.valorMin} inputMode="decimal" autoComplete="off" className="tabular" placeholder="0,00" onChange={set("valorMin")} />}
        </Field>
        <Field label="Valor máximo" error={errors.valorMax}>
          {(props) => <Input {...props} name="valorMax" value={values.valorMax} inputMode="decimal" autoComplete="off" className="tabular" placeholder="0,00" onChange={set("valorMax")} />}
        </Field>
        <Field label="Emissão de">
          {(props) => <Input {...props} type="date" name="emissaoDe" value={values.emissaoDe} onChange={set("emissaoDe")} />}
        </Field>
        <Field label="Emissão até" error={errors.emissaoAte}>
          {(props) => <Input {...props} type="date" name="emissaoAte" value={values.emissaoAte} onChange={set("emissaoAte")} />}
        </Field>
        <Field label="Atualização de">
          {(props) => <Input {...props} type="date" name="atualizacaoDe" value={values.atualizacaoDe} onChange={set("atualizacaoDe")} />}
        </Field>
        <Field label="Atualização até" error={errors.atualizacaoAte}>
          {(props) => <Input {...props} type="date" name="atualizacaoAte" value={values.atualizacaoAte} onChange={set("atualizacaoAte")} />}
        </Field>
        <p className="m-0 text-xs text-muted-foreground sm:col-span-2 lg:col-span-4">Datas no fuso de Brasília, inclusivas. Documento sem o atributo filtrado sai do recorte e é contado abaixo da lista.</p>
      </fieldset>
    </form>
  </section>;
}

/** Compara dois decimais em texto sem float (centavos em bigint). */
function compareDecimal(a: string, b: string): number {
  const cents = (value: string) => {
    const negative = value.startsWith("-");
    const [whole, frac = ""] = value.replace(/^-/, "").split(".");
    const amount = BigInt(whole) * 100n + BigInt((frac + "00").slice(0, 2));
    return negative ? -amount : amount;
  };
  const diff = cents(a) - cents(b);
  return diff === 0n ? 0 : diff > 0n ? 1 : -1;
}
