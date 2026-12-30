import { type FormEvent, useEffect, useReducer, useRef, useState } from "react";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge, Panel } from "@/components/ui/card";
import { Field, Textarea } from "@/components/ui/input";
import { statusView } from "@/lib/conciliacoes";
import { formatInstant } from "@/lib/coverage";
import { splitKey } from "@/lib/demo";
import {
  type Acao, erroDoMotivo, fechar, INICIAL, ler, reduzir, type Revisao, semVinculo, SITUACAO_LABEL, TEXTO_SEM_VINCULO, textoDoBloqueio,
} from "@/lib/fechamento";
import { formatMoney, formatSignedMoney } from "@/lib/money";

/**
 * SPEC 04D-3 (ADR 023): fechamento interno de uma execução. Estados e recusas estão em lib/fechamento.ts. Quem usa passa
 * `key` por escopo e execução: trocar de execução desmonta, cancela o pedido em curso e descarta o texto.
 */
export function Fechamento({ runId, raiz }: { runId: string; raiz: string }) {
  const [{ revisao, fase, aviso }, dispatch] = useReducer(reduzir, INICIAL);
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string>();
  const campo = useRef<HTMLDivElement>(null);
  const mensagem = useRef<HTMLDivElement>(null);
  const pedido = useRef<AbortController>(undefined);
  const alvo = { runId, raiz };
  const ocupado = fase !== undefined;
  const focarCampo = () => campo.current?.querySelector("textarea")?.focus();

  async function executar(inicio: Acao, trabalho: (signal: AbortSignal) => Promise<Acao | undefined>) {
    const atual = new AbortController();
    pedido.current = atual;
    dispatch(inicio);
    const acao = await trabalho(atual.signal);
    if (!acao) return;
    if (acao.type === "falhou" && acao.aviso.kind === "campo") setErro(acao.aviso.texto);
    dispatch(acao);
  }
  const carregar = () => executar({ type: "ler" }, (signal) => ler(alvo, signal));
  const recarregar = () => { if (!ocupado) void carregar(); };

  useEffect(() => {
    void carregar();
    return () => pedido.current?.abort();
  }, []);

  // O botão que a pessoa usou some ou muda de sentido; o foco vai ao resultado da ação. Leitura inicial não rouba foco.
  useEffect(() => {
    if (aviso?.kind === "campo") focarCampo();
    else if (aviso && revisao) mensagem.current?.focus();
  }, [aviso]);

  function enviar(event: FormEvent, versaoEsperada: string) {
    event.preventDefault();
    if (ocupado) return;
    const invalido = erroDoMotivo(motivo);
    setErro(invalido);
    if (invalido) { focarCampo(); return; }
    void executar({ type: "enviar" }, (signal) => fechar(alvo, { motivo: motivo.trim(), versaoEsperada }, signal));
  }

  return <Panel title="Fechamento da execução" headingId="fechamento-heading" aria-busy={ocupado || undefined}
    description="Registro interno. Não é aprovação fiscal." bodyClassName="grid grid-cols-[minmax(0,1fr)] gap-3"
    actions={revisao && <>
      {revisao.relatorioParcial && <Badge tone="warning">Relatório parcial</Badge>}
      <Badge><span className="sr-only">Situação do fechamento: </span>{SITUACAO_LABEL[revisao.situacao]}</Badge>
    </>}>
    {!revisao && fase === "lendo" && <LoadingState label="Carregando o fechamento" lines={2} />}
    <span role="status" className="sr-only">{fase === "enviando" ? "Fechando" : ""}</span>
    <div ref={mensagem} tabIndex={-1} className="empty:hidden">
      {aviso?.kind === "fechado" && <Alert tone="success">Execução fechada. Os valores calculados não mudam.</Alert>}
      {aviso?.kind === "recarregado" && <Alert tone="info">Situação recarregada.</Alert>}
      {aviso?.kind === "recusado" && <Alert tone="warning">{aviso.texto}</Alert>}
      {aviso?.kind === "leitura" && <ErrorState embedded className="-mx-gutter" title="Não foi possível carregar o fechamento"
        error={aviso.error} onRetry={recarregar} />}
      {aviso?.kind === "envio" && <ErrorState embedded className="-mx-gutter" title="Não foi possível fechar" error={aviso.error} />}
    </div>
    {revisao?.fechamento && <dl className="m-0 grid gap-2 text-sm">
      <div><dt className="text-[13px] text-muted-foreground">Motivo do fechamento</dt>
        <dd className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{revisao.fechamento.motivo}</dd></div>
      <div><dt className="text-[13px] text-muted-foreground">Fechada por</dt>
        <dd className="m-0 [overflow-wrap:anywhere]">{revisao.fechamento.autorNome}, <Instante iso={revisao.fechamento.fechadoEm} /></dd></div>
    </dl>}
    {revisao && revisao.bloqueios.length > 0 && <Alert tone="warning" bodyClassName="grid gap-1">
      {revisao.bloqueios.map((bloqueio) => <p key={bloqueio.codigo} className="m-0">{textoDoBloqueio(bloqueio)}</p>)}
    </Alert>}
    {revisao && semVinculo(revisao) && <p className="m-0 text-[13px] text-muted-foreground">{TEXTO_SEM_VINCULO}</p>}
    {revisao?.podeFechar && <form noValidate onSubmit={(event) => enviar(event, revisao.versao)} aria-label="Fechar execução"
      className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <div ref={campo}>
        <Field label="Motivo do fechamento" hint="Obrigatório, até 500 caracteres." error={erro}>
          {(props) => <Textarea {...props} name="motivo" required readOnly={ocupado} value={motivo}
            onChange={(event) => { setMotivo(event.target.value); setErro(undefined); }} />}
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button type="submit" aria-disabled={ocupado || undefined} aria-describedby="fechamento-dica">
          {fase === "enviando" ? "Fechando" : "Fechar execução"}</Button>
        <span id="fechamento-dica" className="text-[13px] text-muted-foreground">Não é possível desfazer.</span>
      </div>
    </form>}
    {revisao?.situacao === "ABERTA" && <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button variant="outline" size="sm" aria-disabled={ocupado || undefined} onClick={recarregar}>
        {fase === "lendo" ? "Recarregando" : "Recarregar situação"}</Button>
      <span className="text-[13px] text-muted-foreground">Recarregue depois de registrar uma tratativa.</span>
    </div>}
    {revisao && revisao.ressalvas.length > 0 && <Ressalvas itens={revisao.ressalvas} />}
  </Panel>;
}

const Instante = ({ iso }: { iso: string }) => <time dateTime={iso} className="tabular">{formatInstant(iso)}</time>;

/** Diferenças com justificativa aceita: valor original, quem propôs, quem aceitou e por quê. Na fechada, é a lista congelada. */
function Ressalvas({ itens }: { itens: Revisao["ressalvas"] }) {
  return <details open className="-mx-gutter border-t border-regua px-gutter pt-3">
    <summary className="cursor-pointer text-sm font-semibold pointer-coarse:min-h-11">Ressalvas: <span className="tabular">{itens.length}</span></summary>
    <ol className="m-0 list-none divide-y divide-regua p-0 text-sm">
      {itens.map((item) => <li key={item.resultadoId} className="grid grid-cols-[minmax(0,1fr)] gap-1 py-2">
        <span className="font-semibold">{statusView(item.status).label}</span>
        <code className="font-mono text-[13px] [overflow-wrap:anywhere]">
          {splitKey(item.chave).map((parte, indice) => <span key={indice}>{indice > 0 && <wbr />}{parte}</span>)}</code>
        <p className="m-0 text-[13px] text-muted-foreground tabular">
          Receita <span className="whitespace-nowrap">{formatMoney(item.rfb)}</span>, SAP{" "}
          <span className="whitespace-nowrap">{formatMoney(item.sap)}</span>, SAP − Receita{" "}
          <span className="whitespace-nowrap">{formatSignedMoney(item.delta)}</span></p>
        <Texto rotulo={`Justificativa de ${item.propostaPor}`} valor={item.justificativa} />
        {item.evidencia !== null && <Texto rotulo="Referência da evidência" valor={item.evidencia} />}
        <Texto rotulo={`Parecer de ${item.aceitaPor}`} valor={item.parecer} />
        <p className="m-0 text-[13px] text-muted-foreground">Aceita em <Instante iso={item.aceitaEm} /></p>
      </li>)}
    </ol>
  </details>;
}

function Texto({ rotulo, valor }: { rotulo: string; valor: string }) {
  return <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]"><span className="text-muted-foreground">{rotulo}: </span>{valor}</p>;
}
