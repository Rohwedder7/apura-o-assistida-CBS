import { type ReactNode, useEffect, useRef, useState } from "react";
import { CircleCheck, CircleDot, TriangleAlert, X } from "lucide-react";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge, type BadgeTone, Panel } from "@/components/ui/card";
import { Pager, PageStep } from "@/components/ui/pagination";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatRaiz } from "@/lib/acessos";
import { formatDateTime } from "@/lib/format";
import {
  ERROS_POR_PAGINA, formatPeriodo, LAYOUT_NFE, LEITURA_POLL, lerErros, lerPrevia, type LinhaAmostra, localDoErro, type LoteSap, OPERACAO_LABEL,
  type Previa, totaisDaPrevia,
} from "@/lib/importacao-sap";
import { formatMoney } from "@/lib/money";
import { useResource } from "@/lib/use-resource";
import { ConfirmarLote, LoteGravado } from "./confirmacao";

const SITUACAO: Record<Previa["situacao"], { label: string; tone: BadgeTone; icon: typeof CircleDot }> = {
  PROCESSANDO: { label: "Processando", tone: "info", icon: CircleDot },
  VALIDADO: { label: "Validado", tone: "success", icon: CircleCheck },
  BLOQUEADO: { label: "Bloqueado", tone: "warning", icon: TriangleAlert },
  FALHOU: { label: "Falhou", tone: "danger", icon: X },
};
const plural = (quantidade: number, um: string, varios: string) => `${quantidade} ${quantidade === 1 ? um : varios}`;

/** Montado com `key` por raiz e importação: nada de um envio aparece em outro. */
export function PreviaImportacao({ raiz, importId, focar }: { raiz: string; importId: string; focar: boolean }) {
  const previa = useResource((signal) => lerPrevia(raiz, importId, signal), []);
  const [consultas, setConsultas] = useState(0);
  const [gravado, setGravado] = useState<LoteSap>();
  const { data, error, loading, retry } = previa;
  const processando = data?.situacao === "PROCESSANDO";
  const pausado = processando && consultas >= LEITURA_POLL.maxAttempts;

  useEffect(() => {
    if (!processando || loading || error || pausado) return;
    const timer = window.setTimeout(() => { setConsultas((atual) => atual + 1); retry(); }, LEITURA_POLL.intervalMs);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [processando, loading, error, pausado]);

  // O resultado aparece abaixo do formulário: logo depois do envio, o foco vai ao título dele. Ao recarregar a página, não.
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focar) area.current?.querySelector<HTMLElement>("h2")?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loteId = gravado?.loteId ?? data?.loteId ?? undefined;
  const situacao = data && SITUACAO[data.situacao];
  const Icon = situacao?.icon;
  return <div ref={area} className="grid grid-cols-[minmax(0,1fr)] gap-5">
    <Panel title="Prévia do arquivo" headingId="previa-heading"
      description={`Raiz ${formatRaiz(raiz)}${data ? ` · enviado em ${formatDateTime(data.recebidoEm)}` : ""}`}
      actions={situacao && Icon && <Badge tone={situacao.tone}><Icon size={12} aria-hidden />{situacao.label}</Badge>}>
      {!data && !error && <LoadingState label="Carregando a prévia" />}
      {error && <ErrorState title="Não foi possível carregar a prévia" error={error} onRetry={retry} className={data && "mb-4"} />}
      <div aria-live="polite">{data && (data.layout.versao === LAYOUT_NFE
        ? <Desfecho previa={data} confirmado={loteId !== undefined} pausado={pausado} onContinuar={() => { setConsultas(0); retry(); }} />
        : <EmptyState live={false} title="Importação de outro modelo">Este envio não usou o arquivo modelo desta tela, por isso a prévia não aparece aqui.</EmptyState>)}</div>
      {data?.contagens && data.layout.versao === LAYOUT_NFE && <Contagens contagens={data.contagens} />}
    </Panel>
    {data?.contagens && data.layout.versao === LAYOUT_NFE && <>
      {data.contagens.inconsistencias > 0 && <Erros raiz={raiz} importId={importId} total={data.contagens.inconsistencias} />}
      {data.totais.length > 0 && <Totais previa={data} />}
      {loteId ? <LoteGravado raiz={raiz} loteId={loteId} gravado={gravado} />
        : data.podeConfirmar && <ConfirmarLote key={data.versaoPrevia} raiz={raiz} previa={data} onConfirmado={setGravado} onRecarregar={retry} />}
      {data.amostra.length > 0 && <Amostra linhas={data.amostra} total={data.contagens.linhas} />}
    </>}
  </div>;
}

function Desfecho({ previa, confirmado, pausado, onContinuar }: { previa: Previa; confirmado: boolean; pausado: boolean; onContinuar(): void }) {
  if (previa.situacao === "PROCESSANDO") return pausado
    ? <Alert tone="warning">
      <p className="m-0">A leitura está demorando mais que o normal e a tela parou de consultar. O arquivo continua na fila.</p>
      <Button variant="outline" size="sm" className="mt-2" onClick={onContinuar}>Consultar de novo</Button>
    </Alert>
    : <Alert tone="info">Lendo o arquivo. A prévia aparece aqui quando a leitura terminar.</Alert>;
  if (previa.situacao === "FALHOU") return <ErrorState title="A leitura do arquivo falhou" error={previa.erro?.message ?? "Envie o arquivo de novo."} />;
  if (previa.situacao === "BLOQUEADO") return <Alert tone="warning">
    O arquivo tem {plural(previa.contagens?.inconsistencias ?? 0, "erro", "erros")} e não pode ser usado. Corrija a planilha e envie de novo.
  </Alert>;
  return <Alert tone="success">
    <p className="m-0">O arquivo não tem erros.</p>
    <p className="mt-1 mb-0 font-normal">{confirmado ? "Ele já foi confirmado e gravado." : "Nada foi gravado ainda. Confira os totais e confirme o lote abaixo."}</p>
  </Alert>;
}

function Contagens({ contagens }: { contagens: NonNullable<Previa["contagens"]> }) {
  const vazias = contagens.ignoradas.LINHA_VAZIA ?? 0;
  return <dl className="mt-4 mb-0 grid grid-cols-2 gap-x-6 gap-y-3 text-sm md:grid-cols-4">
    <Item termo="Notas lidas">{contagens.linhas}</Item>
    <Item termo="Notas sem erro">{contagens.aptas}</Item>
    <Item termo="Notas com erro">{contagens.rejeitadas}</Item>
    <Item termo="Linhas vazias ignoradas">{vazias}</Item>
  </dl>;
}

function Item({ termo, children }: { termo: string; children: ReactNode }) {
  return <div><dt className="text-[13px] text-muted-foreground">{termo}</dt><dd className="m-0 font-semibold tabular">{children}</dd></div>;
}

function Erros({ raiz, importId, total }: { raiz: string; importId: string; total: number }) {
  // Cursor do servidor: só dá para voltar pelas páginas já vistas.
  const [pilha, setPilha] = useState<number[]>([0]);
  const pagina = useResource((signal) => lerErros(raiz, importId, pilha[pilha.length - 1], signal), [pilha]);
  const itens = pagina.data?.itens ?? [];
  const inicio = (pilha.length - 1) * ERROS_POR_PAGINA + 1;
  const proximo = pagina.data?.proximo ?? null;
  return <Panel title="Erros para corrigir" headingId="erros-heading" bodyClassName="p-0"
    description="A linha é a da planilha. O valor da célula não é repetido aqui.">
    {pagina.loading && !pagina.data && <LoadingState label="Carregando os erros" className="p-gutter" />}
    {pagina.error && <ErrorState embedded error={pagina.error} onRetry={pagina.retry} />}
    {!pagina.error && <ul className="m-0 list-none p-0" aria-busy={pagina.loading}>
      {itens.map((erro) => <li key={erro.ordinal} className="grid gap-x-4 gap-y-0.5 border-b border-regua px-gutter py-2.5 text-sm last:border-b-0 md:grid-cols-[24rem_minmax(0,1fr)]">
        <span className="font-semibold tabular">{localDoErro(erro)}</span><span className="text-tinta-2">{erro.mensagem}</span>
      </li>)}
    </ul>}
    {total > ERROS_POR_PAGINA && <Pager label="Paginação dos erros">
      <p role="status" className="m-0 mr-auto tabular">
        {pagina.loading ? "Carregando página…" : itens.length > 0 ? `Erros ${inicio} a ${inicio + itens.length - 1} de ${total}` : "Nenhum erro"}
      </p>
      <PageStep dir="first" disabled={pagina.loading || pilha.length === 1} onClick={() => setPilha([0])} />
      <PageStep dir="prev" disabled={pagina.loading || pilha.length === 1} onClick={() => setPilha((atual) => atual.slice(0, -1))} />
      <PageStep dir="next" disabled={pagina.loading || proximo === null} onClick={() => proximo !== null && setPilha((atual) => [...atual, proximo])} />
    </Pager>}
  </Panel>;
}

function Totais({ previa }: { previa: Previa }) {
  return <Panel title="Totais por período e operação" headingId="totais-heading" bodyClassName="p-0"
    description={`Saída e Entrada ficam separadas e não são somadas.${previa.situacao === "BLOQUEADO" ? " Só entram as notas sem erro." : ""}`}>
    <div role="region" aria-labelledby="totais-heading" tabIndex={0} className="overflow-x-auto">
      <Table>
        <TableHeader><TableRow className="hover:bg-transparent">
          <TableHead scope="col" className="pl-gutter">Período</TableHead><TableHead scope="col">Operação</TableHead>
          <TableHead scope="col" className="text-right">Notas</TableHead><TableHead scope="col" className="pr-gutter text-right">Valor CBS</TableHead>
        </TableRow></TableHeader>
        <TableBody>{totaisDaPrevia(previa.totais).map((total) => <TableRow key={`${total.periodo}|${total.operacao}`}>
          <TableCell className="pl-gutter tabular">{total.periodo}</TableCell><TableCell>{total.operacao}</TableCell>
          <TableCell className="text-right tabular">{total.notas}</TableCell>
          <TableCell className="pr-gutter text-right font-medium tabular">{formatMoney(total.valor)}</TableCell>
        </TableRow>)}</TableBody>
      </Table>
    </div>
  </Panel>;
}

function Amostra({ linhas, total }: { linhas: LinhaAmostra[]; total: number }) {
  const comErro = linhas.some((linha) => linha.situacao !== "APTA");
  return <Panel title="Amostra das notas" headingId="amostra-heading" bodyClassName="p-0"
    description={`${linhas.length < total ? `As primeiras ${linhas.length} de ${total} notas` : plural(total, "nota", "notas")}, como o sistema leu.${comErro ? " Campo com erro aparece como —." : ""}`}>
    <div role="region" aria-labelledby="amostra-heading" tabIndex={0} className="hidden overflow-x-auto md:block">
      <Table>
        <TableHeader><TableRow className="hover:bg-transparent">
          <TableHead scope="col" className="pl-gutter text-right">Linha</TableHead><TableHead scope="col">Situação</TableHead>
          <TableHead scope="col">Período</TableHead><TableHead scope="col">Número NFe</TableHead><TableHead scope="col">Chave de Acesso</TableHead>
          <TableHead scope="col">Operação</TableHead><TableHead scope="col">CFOP</TableHead>
          <TableHead scope="col" className="text-right">Valor Total da Nota</TableHead><TableHead scope="col" className="pr-gutter text-right">Valor CBS</TableHead>
        </TableRow></TableHeader>
        <TableBody>{linhas.map(({ ordinal, linha, situacao, normalizado: nota }) => <TableRow key={ordinal}>
          <TableCell className="pl-gutter text-right tabular">{linha}</TableCell><TableCell><SituacaoDaNota situacao={situacao} /></TableCell>
          <TableCell className="tabular">{nota.competencia ? formatPeriodo(nota.competencia) : "—"}</TableCell>
          <TableCell className="tabular">{nota.numeroNf ?? "—"}</TableCell>
          <TableCell className="font-mono text-[13px]">{nota.chaveDocumento ?? "—"}</TableCell>
          <TableCell>{nota.operacao ? OPERACAO_LABEL[nota.operacao] : "—"}</TableCell><TableCell className="tabular">{nota.cfop ?? "—"}</TableCell>
          <TableCell className="text-right tabular">{formatMoney(nota.valorTotal)}</TableCell>
          <TableCell className="pr-gutter text-right tabular">{formatMoney(nota.valor)}</TableCell>
        </TableRow>)}</TableBody>
      </Table>
    </div>
    <ul className="m-0 list-none divide-y divide-regua p-0 md:hidden">
      {linhas.map(({ ordinal, linha, situacao, normalizado: nota }) => <li key={ordinal} className="px-gutter py-3 text-sm">
        <p className="m-0 flex items-center justify-between gap-3 font-semibold">Linha {linha}<SituacaoDaNota situacao={situacao} /></p>
        <dl className="mt-2 mb-0 grid grid-cols-2 gap-x-4 gap-y-2">
          <Campo termo="Período">{nota.competencia ? formatPeriodo(nota.competencia) : "—"}</Campo><Campo termo="Número NFe">{nota.numeroNf ?? "—"}</Campo>
          <Campo termo="Operação">{nota.operacao ? OPERACAO_LABEL[nota.operacao] : "—"}</Campo><Campo termo="CFOP">{nota.cfop ?? "—"}</Campo>
          <Campo termo="Valor Total da Nota">{formatMoney(nota.valorTotal)}</Campo><Campo termo="Valor CBS">{formatMoney(nota.valor)}</Campo>
          <Campo termo="Chave de Acesso" className="col-span-2"><span className="font-mono text-[13px] break-all">{nota.chaveDocumento ?? "—"}</span></Campo>
        </dl>
      </li>)}
    </ul>
  </Panel>;
}

function SituacaoDaNota({ situacao }: { situacao: LinhaAmostra["situacao"] }) {
  return situacao === "APTA"
    ? <Badge tone="success"><CircleCheck size={12} aria-hidden />Sem erro</Badge>
    : <Badge tone="warning"><TriangleAlert size={12} aria-hidden />Com erro</Badge>;
}

function Campo({ termo, className, children }: { termo: string; className?: string; children: ReactNode }) {
  return <div className={className}><dt className="text-[13px] text-muted-foreground">{termo}</dt><dd className="m-0 tabular">{children}</dd></div>;
}
