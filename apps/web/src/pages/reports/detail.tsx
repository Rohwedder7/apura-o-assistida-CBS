import type { ReactNode, Ref } from "react";
import { ErrorState, LoadingState, NotFoundState } from "@/components/states";
import { Alert } from "@/components/ui/card";
import type { ApiError } from "@/lib/api";
import { formatInstant } from "@/lib/coverage";
import { formatPa } from "@/lib/demo";
import { formatCnpj } from "@/lib/format";
import { formatMoney, formatSignedMoney } from "@/lib/money";
import {
  APROVACAO_LABEL, type Detalhe, erroRelatorio, motivoLabel, ORIGEM_DADO_LABEL, parceiroMotivoLabel, parceiroOrigemTexto, type RelState, shortSha, type SituacaoDoc, valueText,
} from "@/lib/relatorios";
import { Drawer } from "./detail-drawer";
import { HistoricoDocumento } from "./historico";
import { SituacaoBadge } from "./situacao";

export const DETAIL_HEADING = "detalhe-documento-heading";
const GRUPO_LABEL: Record<string, string> = {
  apuracao: "Apuração", apropriacao: "Apropriação", utilizacao: "Utilização", nao_utilizado: "Não utilizado", debito: "Débito",
};

function Line({ term, children, strong }: { term: string; children: ReactNode; strong?: boolean }) {
  return <div className="flex items-baseline justify-between gap-4 py-1.5">
    <dt className="text-muted-foreground">{term}</dt>
    <dd className={`m-0 text-right tabular ${strong ? "font-semibold" : "font-medium"}`}>{children}</dd>
  </div>;
}

function Comparison({ title, item, receitaLabel }: { title: string; item: SituacaoDoc; receitaLabel: string }) {
  const ambiguo = item.status === "ambiguo";
  return <section className="grid content-start gap-2">
    <div className="flex flex-wrap items-center gap-2"><h3 className="m-0 text-sm font-semibold">{title}</h3><SituacaoBadge status={item.status} /></div>
    <dl className="m-0 divide-y divide-regua border-y border-regua text-sm">
      <Line term={receitaLabel}>{valueText(item.receita, { ambiguo })}</Line>
      <Line term="SAP">{valueText(item.sap, { ambiguo })}</Line>
      <Line term="SAP − Receita" strong>{item.delta === null ? "Não calculado" : formatSignedMoney(item.delta)}</Line>
      {item.motivo && <Line term="Motivo"><span className="font-normal">{motivoLabel(item.motivo)} <code className="font-mono text-[11px] text-muted-foreground">{item.motivo}</code></span></Line>}
      {item.ladoObservado && <Line term="Lado observado">{item.ladoObservado === "SAP" ? "SAP" : "Receita"}</Line>}
    </dl>
  </section>;
}

function Content({ data, state }: { data: Detalhe; state: RelState }) {
  const pendente = data.apuracao.status === "cobertura_pendente" || data.apropriacao?.status === "cobertura_pendente";
  const multi = data.linhasSap.length > 1;
  return <div className="grid gap-4 px-gutter py-3">
    {pendente && <Alert tone="warning">
      Cobertura pendente: não é possível afirmar que a nota existe só {data.apuracao.status === "cobertura_pendente" && data.apuracao.ladoObservado
        ? (data.apuracao.ladoObservado === "RECEITA" ? "na Receita" : "no SAP")
        : "em uma das fontes"}.
      A coleta de uma das fontes está incompleta para esta natureza.
    </Alert>}
    <dl className="m-0 grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2 lg:grid-cols-3">
      <div className="grid gap-0.5"><dt className="text-muted-foreground">Nota</dt><dd className="m-0 tabular">{data.numero ? <>{data.numero.valor} <span className="text-muted-foreground">({ORIGEM_DADO_LABEL[data.numero.origem]})</span></> : "Não informado"}</dd></div>
      <div className="grid gap-0.5"><dt className="text-muted-foreground">Operação</dt><dd className="m-0">{data.operacao === "entrada" ? "Entrada (crédito)" : "Saída (débito)"}</dd></div>
      <div className="grid gap-0.5"><dt className="text-muted-foreground">PA e corte</dt><dd className="m-0 tabular">{formatPa(state.pa)} · {formatInstant(data.contexto.corte)}</dd></div>
      <div className="grid gap-0.5 sm:col-span-2 lg:col-span-3"><dt className="text-muted-foreground">Chave de acesso</dt><dd className="m-0 font-mono break-all">{data.chave}</dd></div>
      <div className="grid gap-0.5 sm:col-span-2 lg:col-span-3"><dt className="text-muted-foreground">{data.operacao === "entrada" ? "Fornecedor" : "Cliente"}</dt>
        <dd className="m-0">{data.parceiro
          ? <><code className="font-mono">{formatCnpj(data.parceiro.cnpj)}</code> <span className="text-muted-foreground">({data.parceiro.origem === "DERIVADO_DA_CHAVE" ? "CNPJ emitente, derivado da chave de acesso" : parceiroOrigemTexto(data.parceiro.origem)})</span>
            {data.parceiro.divergencias && <span className="block text-warning">Fontes divergentes: {data.parceiro.divergencias.map((d) => `${d.origem === "SAP" ? "SAP" : "chave de acesso"} informa ${formatCnpj(d.cnpj)}`).join("; ")}. Vale a fonte de maior precedência.</span>}</>
          : <>Não informado{data.parceiroMotivo && <span className="text-muted-foreground"> ({parceiroMotivoLabel(data.parceiroMotivo)})</span>}</>}</dd></div>
    </dl>
    <div className="grid gap-4 md:grid-cols-2">
      <Comparison title="Apuração" item={data.apuracao} receitaLabel="Receita (apurado)" />
      {data.apropriacao ? <Comparison title="Apropriação" item={data.apropriacao} receitaLabel="Apropriado pela Receita" />
        : <p className="m-0 text-[13px] text-muted-foreground">Apropriação só existe em entradas (crédito).</p>}
    </div>
    <div className="grid gap-4 md:grid-cols-2">
      <section aria-labelledby="linhas-sap-heading" className="grid content-start gap-2">
        <h3 id="linhas-sap-heading" className="m-0 text-sm font-semibold">Linhas SAP · <span className="tabular">{data.linhasSap.length}</span></h3>
        {data.linhasSap.length === 0 ? <p className="m-0 text-[13px] text-muted-foreground">Nenhuma linha no SAP para esta chave.</p>
          : <ul className="m-0 list-none divide-y divide-regua border-y border-regua p-0 text-sm">
              {data.linhasSap.map((linha) => <li key={linha.referencia} className="grid gap-0.5 py-1.5">
                <div className="flex items-baseline justify-between gap-3"><code className="font-mono text-[13px]">{linha.itemId}</code><span className="tabular">{formatMoney(linha.valorCbs)}</span></div>
                {data.operacao === "entrada" && <div className="flex items-baseline justify-between gap-3 text-[13px] text-muted-foreground">
                  <span>Crédito apropriado</span><span className="tabular">{linha.creditoApropriado === null ? "Apropriação SAP não informada" : formatMoney(linha.creditoApropriado)}</span></div>}
              </li>)}
            </ul>}
        {multi && data.somaLinhasSap !== null && <p className="m-0 flex items-baseline justify-between gap-3 text-[13px]">
          <span>Soma das linhas <span className="text-warning">(regra N:1 não aprovada pelo Fiscal)</span></span><span className="tabular font-semibold">{formatMoney(data.somaLinhasSap)}</span></p>}
      </section>
      <section aria-labelledby="receita-estagios-heading" className="grid content-start gap-2">
        <h3 id="receita-estagios-heading" className="m-0 text-sm font-semibold">Receita por estágio</h3>
        {data.estagiosReceita.length === 0 ? <p className="m-0 text-[13px] text-muted-foreground">Nenhum registro da Receita para esta chave.</p>
          : <ul className="m-0 list-none divide-y divide-regua border-y border-regua p-0 text-sm">
              {data.estagiosReceita.map((estagio) => <li key={`${estagio.origem}-${estagio.modelo}-${estagio.metrica}`} className="flex items-baseline justify-between gap-3 py-1.5">
                <span className="min-w-0"><span className="text-xs text-muted-foreground">{GRUPO_LABEL[estagio.grupo] ?? estagio.grupo} · </span>{estagio.rotulo}
                  <span className="block text-xs text-muted-foreground">origem {estagio.origem}, modelo {estagio.modelo}</span></span>
                <span className="shrink-0 text-right tabular">{formatMoney(estagio.valor)}
                  <span className="block text-xs text-muted-foreground">{estagio.origemValor === "OMITIDO_ZERO" ? "omitido na fonte" : "informado"}</span></span>
              </li>)}
            </ul>}
      </section>
    </div>
    <HistoricoDocumento state={state} doc={data.docId} />
    <details className="group">
      <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium text-brand">Evidência de origem</summary>
      <dl className="m-0 mt-2 grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-[11rem_minmax(0,1fr)]">
        <dt className="text-muted-foreground">Procedência</dt>
        <dd className="m-0">{data.evidencia.receita ? <>{data.evidencia.receita.procedencia.rotulo} · lote <code className="font-mono" title={data.evidencia.receita.loteId}>{data.evidencia.receita.loteId.slice(0, 8)}</code> versão <span className="tabular">{data.evidencia.receita.versao}</span> · gravado no banco em <span className="tabular">{formatInstant(data.evidencia.receita.capturadoEm)}</span></> : `Sem lote para esta natureza (${data.contexto.procedencia.receita.rotulo})`}</dd>
        <dt className="text-muted-foreground">Arquivo do lote</dt>
        <dd className="m-0">{data.evidencia.receita ? <>Formato oficial · esquema <code className="font-mono">{data.evidencia.receita.versaoEsquema}</code> · gerado em <span className="tabular">{formatInstant(data.evidencia.receita.geradoEm)}</span>
          <code className="mt-0.5 block font-mono break-all">{data.evidencia.receita.sha256}</code></> : "Nenhum"}</dd>
        <dt className="text-muted-foreground">Registros da Receita</dt>
        <dd className="m-0">{data.registrosReceita.length ? <ul className="m-0 grid list-none gap-0.5 p-0">{data.registrosReceita.map((r, index) =>
          <li key={`${r.origem}-${r.modelo}-${index}`}>origem {r.origem}, modelo {r.modelo} · emissão {r.emissao ? <span className="tabular">{formatInstant(r.emissao)}</span> : "não informada"}
            {r.lote && <> · lote <code className="font-mono" title={r.lote.sha256}>{shortSha(r.lote.sha256)}</code> de <span className="tabular">{formatInstant(r.lote.capturedAt)}</span></>}</li>)}</ul> : "Nenhum"}</dd>
        <dt className="text-muted-foreground">Ponteiros na Receita</dt>
        <dd className="m-0">{data.estagiosReceita.length ? <ul className="m-0 grid list-none gap-0.5 p-0">{[...new Set(data.estagiosReceita.map((e) => e.ponteiro))].map((ponteiro) =>
          <li key={ponteiro}><code className="font-mono break-all">{ponteiro}</code></li>)}</ul> : "Nenhum"}</dd>
        <dt className="text-muted-foreground">Lote SAP</dt>
        <dd className="m-0">{data.evidencia.sap ? <>Layout <code className="font-mono">{data.evidencia.sap.layout}</code> · corte <span className="tabular">{formatInstant(data.evidencia.sap.corte)}</span> · coluna de apropriação {data.evidencia.sap.homologacaoApropriacao === "SINTETICA" ? "sintética, não homologada" : "não declarada"}
          <code className="mt-0.5 block font-mono break-all">{data.evidencia.sap.sha256}</code></> : data.contexto.environment === "demo" ? "SAP não importado para este escopo" : "SAP não disponível neste ambiente"}</dd>
        <dt className="text-muted-foreground">Linhas no lote</dt>
        <dd className="m-0">{data.linhasSap.length ? data.linhasSap.map((linha) => linha.referencia).join(", ") : "Nenhuma"}</dd>
        <dt className="text-muted-foreground">Aprovação fiscal</dt><dd className="m-0">{APROVACAO_LABEL[data.contexto.aprovacaoFiscal] ?? "Não reconhecida"}</dd>
      </dl>
    </details>
  </div>;
}

/**
 * Detalhe do documento em drawer (SPEC 05J): `?doc=` na URL abre; Esc, "Fechar", clique fora e Voltar do navegador
 * fecham; filtros, ordenação, página e rolagem da lista ficam como estavam e o foco volta ao gatilho da linha.
 */
export function DocumentDrawer({ state, detalhe, error, loading, headingRef, headingId, animate, onClose, onRetry }: {
  state: RelState; detalhe?: Detalhe; error?: ApiError; loading: boolean; headingRef: Ref<HTMLHeadingElement>; headingId: string;
  animate: boolean; onClose(): void; onRetry(): void;
}) {
  let body: ReactNode;
  if (error?.status === 404) {
    body = <NotFoundState embedded title="Documento não encontrado" action={<span />}>
      Não há documento com este identificador na matriz <span className="font-mono">{state.raiz}</span> e no PA <span className="tabular">{formatPa(state.pa)}</span>. Feche o painel para voltar à lista.
    </NotFoundState>;
  } else if (error) body = <ErrorState embedded {...erroRelatorio(error, "Não foi possível carregar o detalhe")} onRetry={onRetry} />;
  else if (!detalhe || loading) body = <LoadingState label="Carregando o detalhe do documento" lines={6} className="p-gutter" />;
  else if (detalhe.contexto.baseCnpj !== state.raiz || detalhe.contexto.pa !== state.pa) body = <NotFoundState embedded title="Documento de outro escopo" action={<span />}>Nenhum valor é exibido fora do escopo selecionado.</NotFoundState>;
  else body = <Content data={detalhe} state={state} />;
  const nota = detalhe?.numero?.valor;
  return <Drawer open={Boolean(state.doc)} onDismiss={onClose} headingId={headingId} headingRef={headingRef} animate={animate} busy={loading}
    title={<>Detalhes{nota && !loading ? <> da nota <span className="tabular">{nota}</span></> : " do documento"}</>}>
    {body}
  </Drawer>;
}
