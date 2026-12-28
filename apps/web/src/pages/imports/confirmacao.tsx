import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { ConfirmRootDialog } from "@/components/confirm-root-dialog";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Panel } from "@/components/ui/card";
import { Field, Select } from "@/components/ui/input";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import {
  acaoDoErro, confirmarImportacao, criarChaves, type Filiais, FILIAIS_LABEL, formatPeriodo, lerLote, lerLotes, type LoteSap, MAX_PERIODOS,
  type Modo, MODO_LABEL, motivoSemEnvio, pedidoDeConfirmacao, periodosDaPrevia, type Previa, situacaoDosPeriodos,
} from "@/lib/importacao-sap";
import { Link } from "@/lib/router";
import { useResource } from "@/lib/use-resource";

type Escolha = { modo: Modo | ""; filiais: Filiais | "" };
const notas = (quantidade: number) => (quantidade === 1 ? "1 nota" : `${quantidade} notas`);
const lista = (periodos: readonly string[]) => periodos.map(formatPeriodo).join(", ");

/** SPEC 03C · F4: escolha do modo e das filiais e gravação do lote. Nada vem marcado: a pessoa precisa dizer. */
export function ConfirmarLote({ raiz, previa, onConfirmado, onRecarregar }: {
  raiz: string; previa: Previa; onConfirmado(lote: LoteSap): void; onRecarregar(): void;
}) {
  const { session } = useAuth();
  const motivo = motivoSemEnvio(session.status === "authenticated" ? session.user.acessos : [], raiz);
  const periodos = periodosDaPrevia(previa);
  const demais = periodos.length > MAX_PERIODOS;
  const lotes = useResource((signal) => lerLotes(raiz, signal), [], !motivo && !demais);

  const [escolha, setEscolha] = useState<Escolha>({ modo: "", filiais: "" });
  const [problemas, setProblemas] = useState<{ modo?: string; filiais?: string }>({});
  const [dialogo, setDialogo] = useState(false);
  const [gravando, setGravando] = useState(false);
  const [falha, setFalha] = useState<ApiError>();
  const [chaveDe] = useState(() => criarChaves());
  // Ref, e não estado: o segundo clique pode chegar antes da nova renderização.
  const emCurso = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const { gravados, novos, podeComplementar } = situacaoDosPeriodos(periodos, lotes.data?.periodos ?? new Set());
  const ocupado = gravando || lotes.loading;

  function escolher(parte: Partial<Escolha>) {
    setFalha(undefined);
    setEscolha((atual) => ({ ...atual, ...parte }));
    setProblemas((atual) => ({ ...atual, ...Object.fromEntries(Object.keys(parte).map((campo) => [campo, undefined])) }));
  }

  async function gravar() {
    const { modo, filiais } = escolha;
    if (emCurso.current || !lotes.data || !modo || !filiais) return;
    emCurso.current = true;
    const abort = new AbortController();
    controller.current = abort;
    setFalha(undefined);
    setGravando(true);
    try {
      const pedido = pedidoDeConfirmacao(previa, { modo, filiais }, lotes.data.versaoAtual);
      const lote = await confirmarImportacao(raiz, previa.importId, pedido, chaveDe(pedido), abort.signal);
      if (!abort.signal.aborted) onConfirmado(lote);
    } catch (error) {
      if (abort.signal.aborted) return;
      setDialogo(false);
      setFalha(error instanceof ApiError ? error : new ApiError(0, "Falha ao gravar o lote."));
    } finally {
      emCurso.current = false;
      if (!abort.signal.aborted) setGravando(false);
    }
  }

  function enviar(event: FormEvent) {
    event.preventDefault();
    if (ocupado || !lotes.data) return;
    const novosProblemas = {
      modo: escolha.modo ? undefined : "Escolha se o arquivo substitui ou complementa o período.",
      filiais: escolha.filiais ? undefined : "Informe se o arquivo tem todas as filiais.",
    };
    setProblemas(novosProblemas);
    if (novosProblemas.modo || novosProblemas.filiais) {
      formRef.current?.querySelectorAll("select")[novosProblemas.modo ? 0 : 1]?.focus();
      return;
    }
    if (escolha.modo === "SUBSTITUI" && gravados.length > 0) setDialogo(true);
    else void gravar();
  }

  const acao = falha && acaoDoErro(falha);
  function recuperar() {
    if (acao?.faz === "repetir") { void gravar(); return; }
    setFalha(undefined);
    if (acao?.faz === "previa") { onRecarregar(); return; }
    // Os lotes mudaram ou a escolha não serve: a decisão anterior deixou de valer.
    setEscolha((atual) => ({ ...atual, modo: "" }));
    if (acao?.faz === "lotes") lotes.retry();
    // O botão da ação some e os campos podem ficar desabilitados durante a consulta: o foco vai ao título.
    area.current?.querySelector<HTMLElement>("h2")?.focus();
  }

  return <div ref={area}><Panel title="Confirmar o lote" headingId="confirmar-heading"
    description="Confira os totais acima com o SAP. Ao confirmar, você declara que eles estão certos.">
    {motivo && <Alert tone="info">{motivo}</Alert>}
    {!motivo && demais && <Alert tone="warning">
      O arquivo tem {periodos.length} períodos e cada lote aceita até {MAX_PERIODOS}. Divida as notas em mais de um arquivo e envie de novo.
    </Alert>}
    {!motivo && !demais && <>
      {!lotes.data && !lotes.error && <LoadingState label="Consultando os lotes já gravados" lines={2} />}
      {lotes.error && <ErrorState title="Não foi possível consultar os lotes já gravados" error={lotes.error} onRetry={lotes.retry} className="max-w-xl" />}
      {lotes.data && !lotes.error && <form ref={formRef} noValidate className="grid max-w-xl gap-4" onSubmit={enviar}>
        <div className="grid gap-1 text-sm text-tinta-2">
          <p className="m-0">Períodos deste arquivo: <span className="font-semibold tabular">{lista(periodos)}</span>. Os outros períodos não mudam.</p>
          <p className="m-0">{gravados.length === 0 ? "Ainda não há lote deste modelo gravado para eles."
            : <>Já têm lote deste modelo gravado: <span className="font-semibold tabular">{lista(gravados)}</span>.</>}</p>
        </div>
        <div className="grid gap-2">
          <Field label="O que fazer com o período" error={problemas.modo}>
            {(props) => <Select {...props} required value={escolha.modo} disabled={ocupado}
              onChange={(event) => escolher({ modo: event.target.value as Modo })}>
              <option value="" disabled>Escolha</option>
              <option value="SUBSTITUI">{MODO_LABEL.SUBSTITUI}</option>
              <option value="COMPLEMENTA" disabled={!podeComplementar}>{MODO_LABEL.COMPLEMENTA}</option>
            </Select>}
          </Field>
          <ul className="m-0 grid list-disc gap-1 pl-5 text-[13px] text-tinta-2">
            <li><strong>Substituir</strong> troca o período inteiro da empresa: todas as filiais, Saídas e Entradas. Só passa a valer o que está neste arquivo.
              Use também para gravar o primeiro lote do período.</li>
            <li><strong>Complementar</strong> soma estas notas às já gravadas. Se uma delas já estiver gravada no período com a mesma operação, nada é gravado.
              {!podeComplementar && <> Indisponível: não há lote para complementar em <span className="tabular">{lista(novos)}</span>.</>}</li>
          </ul>
        </div>
        <Field label="Filiais neste arquivo" error={problemas.filiais}
          hint="É a sua declaração; o sistema não confere. Escolher só algumas não limita o que Substituir troca.">
          {(props) => <Select {...props} required value={escolha.filiais} disabled={ocupado}
            onChange={(event) => escolher({ filiais: event.target.value as Filiais })}>
            <option value="" disabled>Escolha</option>
            <option value="TODAS">{FILIAIS_LABEL.TODAS}</option>
            <option value="PARCIAIS">{FILIAIS_LABEL.PARCIAIS}</option>
          </Select>}
        </Field>
        <div><Button type="submit" aria-disabled={ocupado || undefined}>{gravando ? "Gravando…" : "Confirmar lote"}</Button></div>
      </form>}
      {falha && <div className="mt-4 grid max-w-xl justify-items-start gap-2">
        <ErrorState className="w-full" title="Não foi possível confirmar o lote" error={falha} />
        {acao && (acao.faz === "empresas"
          ? <Link to="/configuracoes/empresas" className="text-sm font-medium text-brand underline underline-offset-4">{acao.rotulo}</Link>
          : <Button variant="outline" size="sm" onClick={recuperar}>{acao.rotulo}</Button>)}
      </div>}
      <ConfirmRootDialog open={dialogo} title="Substituir o período inteiro" root={raiz} confirmLabel="Substituir e gravar" busy={gravando}
        onConfirm={() => void gravar()} onClose={() => setDialogo(false)}>
        <div className="grid gap-2 text-sm">
          <p className="m-0">As notas já gravadas em <span className="font-semibold tabular">{lista(gravados)}</span> deixam de valer: todas as filiais, Saídas e Entradas.
            No lugar entra só o que está neste arquivo ({notas(previa.contagens?.aptas ?? 0)}).</p>
          {escolha.filiais === "PARCIAIS" && <Alert tone="warning">Você informou que o arquivo tem só algumas filiais. As notas das outras também deixam de valer.</Alert>}
          <p className="m-0 text-tinta-2">O lote anterior continua guardado para consulta.</p>
        </div>
      </ConfirmRootDialog>
    </>}
  </Panel></div>;
}

/** O que foi gravado. `gravado` vem da confirmação; ao reabrir a página, o lote é lido pelo id que a prévia informa. */
export function LoteGravado({ raiz, loteId, gravado }: { raiz: string; loteId: string; gravado?: LoteSap }) {
  const leitura = useResource((signal) => lerLote(raiz, loteId, signal), [loteId], gravado === undefined);
  const lote = gravado ?? leitura.data;
  const area = useRef<HTMLDivElement>(null);
  // Só logo depois de confirmar: o formulário sumiu e o foco precisa de um lugar.
  useEffect(() => {
    if (gravado) area.current?.querySelector<HTMLElement>("h2")?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <div ref={area}><Panel title="Lote gravado" headingId="lote-heading" description="Os totais gravados são os da tabela acima.">
    {!lote && !leitura.error && <LoadingState label="Carregando o lote" lines={2} />}
    {leitura.error && <ErrorState title="Não foi possível carregar o lote" error={leitura.error} onRetry={leitura.retry} />}
    {lote && <>
      <Alert tone="success">Lote gravado com {notas(lote.fatos)} em {formatDateTime(lote.confirmadoEm)}.</Alert>
      <dl className="my-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm md:grid-cols-4">
        <Item termo="Versão do lote">{lote.versao}</Item>
        <Item termo="Períodos">{lista(lote.abrangencia.competencias)}</Item>
        <Item termo="Modo escolhido">{MODO_LABEL[lote.modo]}</Item>
        <Item termo="Filiais declaradas">{FILIAIS_LABEL[lote.abrangencia.filiais]}</Item>
      </dl>
      <Alert tone="info">Gravar o lote não concilia sozinho. A conciliação é criada em Execuções e exige débitos da Receita gravados para a raiz; a demonstração não simula a raiz de uma empresa real cadastrada. Use só dados fictícios.</Alert>
    </>}
  </Panel></div>;
}

function Item({ termo, children }: { termo: string; children: ReactNode }) {
  return <div><dt className="text-[13px] text-muted-foreground">{termo}</dt><dd className="m-0 font-semibold tabular">{children}</dd></div>;
}
