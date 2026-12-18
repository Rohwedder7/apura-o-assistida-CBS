import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { abbreviateKey } from "@/lib/demo";
import { formatCnpj } from "@/lib/format";
import { formatMoney, formatSignedMoney } from "@/lib/money";
import {
  classificacaoOficial, COLUMN_LABEL, type DocItem, formatDay, parceiroMotivoLabel, parceiroOrigemTexto, type Visao, valueText,
} from "@/lib/relatorios";
import { SituacaoBadge } from "./situacao";

/**
 * Colunas da tabela e dos cartões (SPEC 05J). Só apresentação: o valor exibido é o que o servidor devolveu; ordenação,
 * totais e filtros são do servidor (`sort` é o campo enviado em `ordenar`). Ausente = "Não informado", nunca zero.
 */
export type ColumnSpec = { id: string; header: string; numeric?: boolean; sort?: string; width: string; cell(item: DocItem): ReactNode };

const muted = (text: string) => <span className="text-muted-foreground">{text}</span>;
export const NA = <span className="text-muted-foreground">—<span className="sr-only">Não se aplica a esta operação</span></span>;

export function Money({ value, omitido = false, ambiguo = false, signed = false }: { value: string | null; omitido?: boolean; ambiguo?: boolean; signed?: boolean }) {
  if (value === null) return muted(valueText(null, { ambiguo }));
  return <span className="inline-grid justify-items-end"><span className="whitespace-nowrap">{signed ? formatSignedMoney(value) : formatMoney(value)}</span>
    {omitido && <span className="text-xs whitespace-nowrap text-muted-foreground">omitido na fonte</span>}</span>;
}

const STAGE: Record<string, string> = {
  apurado_entrada: "CREDITO_APURADO", apurado_saida: "DEBITO_APURADO", apropriado: "CREDITO_APROPRIADO", a_apropriar: "CREDITO_A_APROPRIAR",
  saldo_credor: "CREDITO_SALDO", extinto: "DEBITO_EXTINTO", suspenso: "DEBITO_SUSPENSO", saldo_devedor: "DEBITO_SALDO",
};
const STAGE_OPERACAO: Record<string, DocItem["operacao"]> = {
  CREDITO_APURADO: "entrada", CREDITO_APROPRIADO: "entrada", CREDITO_A_APROPRIAR: "entrada", CREDITO_SALDO: "entrada",
  DEBITO_APURADO: "saida", DEBITO_EXTINTO: "saida", DEBITO_SUSPENSO: "saida", DEBITO_SALDO: "saida",
};

function stage(item: DocItem, metric: string): ReactNode {
  if (STAGE_OPERACAO[metric] !== item.operacao) return NA;
  const value = item.estagios[metric];
  return value ? <Money value={value.valor} omitido={value.origemValor === "OMITIDO_ZERO"} /> : muted("Não informado");
}

export function Nota({ item }: { item: DocItem }) {
  if (!item.numero) return muted("Sem número");
  return <span className="tabular">Nota {item.numero.valor}{item.numero.origem === "DERIVADO_DA_CHAVE" && <span className="sr-only"> (derivado da chave)</span>}</span>;
}

/** Documento: nota e chave abreviada (completa no title e para leitor de tela); identificador em mono. */
export function Documento({ item }: { item: DocItem }) {
  return <span className="grid gap-0.5">
    <span className="text-[13px] font-medium"><Nota item={item} /></span>
    <code data-ident title={item.chave} className="font-mono text-xs text-tinta-2"><span aria-hidden>{abbreviateKey(item.chave, 4, 10)}</span><span className="sr-only">Chave {item.chave}</span></code>
  </span>;
}

/** `compact` (tabela): origem em 2 palavras e motivo da ausência só no detalhe; cartões mostram o texto completo. */
export function ParceiroCell({ item, compact = false }: { item: DocItem; compact?: boolean }) {
  if (!item.parceiro) return <span className="text-muted-foreground">Não informado
    {item.parceiroMotivo && !compact && <span className="block text-xs whitespace-normal">{parceiroMotivoLabel(item.parceiroMotivo)}</span>}</span>;
  const papel = item.parceiro.papel === "FORNECEDOR" ? "Fornecedor" : "Cliente";
  const curta = item.parceiro.origem === "SAP" ? "SAP" : item.parceiro.origem === "RECOLHIMENTO" ? "recolhimento" : "chave";
  const divergencias = item.parceiro.divergencias ?? [];
  return <span><code data-ident className="font-mono text-[13px] whitespace-nowrap">{formatCnpj(item.parceiro.cnpj)}</code>
    <span className="block text-xs text-muted-foreground">{compact ? `${papel} · ${curta}` : `${papel}, ${parceiroOrigemTexto(item.parceiro.origem)}`}</span>
    {divergencias.length > 0 && <span className="flex items-center gap-1 text-xs text-warning"><TriangleAlert size={12} aria-hidden />Fontes divergentes
      {!compact && <span className="text-muted-foreground">: {divergencias.map((d) => `${d.origem === "SAP" ? "SAP" : "chave"} ${formatCnpj(d.cnpj)}`).join("; ")}</span>}</span>}</span>;
}

const apuracao = (item: DocItem, side: "receita" | "sap") =>
  <Money value={item.apuracao[side]} ambiguo={item.apuracao.status === "ambiguo"} />;

/** Todas as colunas possíveis; a visão escolhe quais existem e a preferência escolhe as visíveis. */
export function columnSpec(visao: Visao, id: string): ColumnSpec | undefined {
  const money = (cell: (item: DocItem) => ReactNode): ColumnSpec => ({ id, header: COLUMN_LABEL[id], numeric: true, sort: id, width: "w-[6.75rem] min-w-[6.75rem]", cell });
  switch (id) {
    case "situacao": return { id, header: "Situação", sort: "situacao", width: "w-[10.5rem] min-w-[10.5rem]", cell: (item) => <SituacaoBadge status={item.apuracao.status} /> };
    case "documento": return { id, header: "Documento", sort: "nota", width: "w-[9rem] min-w-[9rem]", cell: (item) => <Documento item={item} /> };
    case "parceiro": return { id, header: "Parceiro", sort: "parceiro", width: "w-[10rem] min-w-[10rem]", cell: (item) => <ParceiroCell item={item} compact /> };
    case "operacao": return { id, header: "Operação", sort: "operacao", width: "w-[5.5rem] min-w-[5.5rem]", cell: (item) => item.operacao === "entrada" ? "Entrada" : "Saída" };
    case "emissao": return { id, header: "Emissão", sort: "emissao", width: "w-[6.25rem] min-w-[6.25rem]", cell: (item) => item.emissao ? <span className="tabular">{formatDay(item.emissao)}</span> : muted("Não informado") };
    case "atualizacao": return { id, header: "Atualização", sort: "atualizacao", width: "w-[7rem] min-w-[7rem]", cell: (item) => item.atualizacao ? <span className="tabular">{formatDay(item.atualizacao)}</span> : muted("Não informado") };
    case "apurado": return money((item) => stage(item, STAGE[`apurado_${visao === "debitos" ? "saida" : "entrada"}`]));
    case "apropriado": case "a_apropriar": case "saldo_credor": case "extinto": case "suspenso": case "saldo_devedor":
      return money((item) => stage(item, STAGE[id]));
    case "receita": return money((item) => apuracao(item, "receita"));
    case "sap": return money((item) => apuracao(item, "sap"));
    case "delta": return money((item) => item.apuracao.delta === null ? muted("Não calculado") : <Money value={item.apuracao.delta} signed />);
    case "classificacao": return { id, header: "Classificação oficial", width: "w-[10rem] min-w-[10rem]", cell: (item) => Object.keys(item.estagios).length ? classificacaoOficial(item.estagios) : muted("Sem registro da Receita") };
    case "apropriacao": return { id, header: "Apropriação", width: "w-[12.5rem] min-w-[12.5rem]", cell: (item) => item.apropriacao === null ? NA : <span className="grid justify-items-start gap-0.5">
      <SituacaoBadge status={item.apropriacao.status} />
      {item.apropriacao.delta !== null && <span className="tabular text-[13px]">{formatSignedMoney(item.apropriacao.delta)}</span>}
    </span> };
    case "contribuicao": return { ...money((item) => item.contribuicao === null ? muted(valueText(null)) : <span className="font-semibold"><Money value={item.contribuicao} /></span>), width: "w-[9rem] min-w-[9rem]" };
    default: return undefined;
  }
}

export const OPTIONAL_LABEL: Record<string, string> = {
  parceiro: "Parceiro", operacao: "Operação", emissao: "Emissão", atualizacao: "Atualização na Receita", classificacao: "Classificação oficial",
  apropriacao: "Apropriação", ...COLUMN_LABEL,
};
