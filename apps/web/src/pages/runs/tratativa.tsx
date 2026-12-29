import { type FormEvent, useEffect, useReducer, useRef, useState } from "react";
import { ErrorState, LoadingState, RestrictedState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Badge } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { formatInstant } from "@/lib/coverage";
import { formatMoney, formatSignedMoney } from "@/lib/money";
import {
  type Acao, BLOQUEIO_TEXTO, type Caso, type Erros, INICIAL, jaGravado, ler, OPCOES, type Opcao, opcaoAtual, opcoesDe, reduzir, registrar,
  SITUACAO_LABEL, TEXTO_ACEITA, TEXTO_CONFLITO, TEXTO_VALORES_DIFERENTES, validar,
} from "@/lib/tratativas";

/**
 * SPEC 04D (ADR 022): situação, proposta, aceite e reabertura de um documento, com histórico. Estados e recusas estão em
 * lib/tratativas.ts. Quem usa passa `key` por raiz e resultado: trocar de resultado desmonta e cancela o pedido em curso.
 */
export function Tratativa({ resultadoId, runId, raiz }: { resultadoId: string; runId: string; raiz: string }) {
  const [{ caso, fase, aviso }, dispatch] = useReducer(reduzir, INICIAL);
  const [escolha, setOpcao] = useState<Opcao>();
  const [motivo, setMotivo] = useState("");
  const [evidencia, setEvidencia] = useState("");
  const [erros, setErros] = useState<Erros>({});
  const form = useRef<HTMLFormElement>(null);
  const mensagem = useRef<HTMLDivElement>(null);
  const pedido = useRef<AbortController>(undefined);
  const alvo = { resultadoId, raiz };
  const ocupado = fase !== undefined;
  const opcoes = caso ? opcoesDe(caso) : [];
  const opcao = caso ? opcaoAtual(caso, escolha) : "";
  const focar = (nome: keyof Erros) => (form.current?.elements.namedItem(nome) as HTMLElement | null)?.focus();

  async function executar(inicio: Acao, trabalho: (signal: AbortSignal) => Promise<Acao | undefined>) {
    const atual = new AbortController();
    pedido.current = atual;
    dispatch(inicio);
    let acao = await trabalho(atual.signal);
    if (!acao) return;
    // Os campos não mudam durante o pedido, então os desta chamada ainda são os da tela.
    if (acao.type === "lido" && caso) {
      acao = { ...acao, gravado: jaGravado(caso, acao.caso, { opcao, motivo, evidencia }) };
    }
    if (acao.type === "registrado" || (acao.type === "lido" && acao.gravado)) { setOpcao(undefined); setMotivo(""); setEvidencia(""); }
    if (acao.type === "falhou" && acao.aviso.kind === "campo") setErros({ motivo: acao.aviso.texto });
    dispatch(acao);
  }
  const carregar = () => executar({ type: "ler" }, (signal) => ler(alvo, signal));

  useEffect(() => {
    void carregar();
    return () => pedido.current?.abort();
  }, []);

  // O botão que a pessoa usou some ou muda de sentido; o foco vai ao resultado da ação. Leitura inicial não rouba foco.
  useEffect(() => {
    if (aviso?.kind === "campo") focar("motivo");
    else if (aviso && caso) mensagem.current?.focus();
  }, [aviso]);

  function enviar(event: FormEvent) {
    event.preventDefault();
    if (ocupado || !caso) return;
    const lido = validar({ opcao, motivo, evidencia });
    if ("erros" in lido) {
      setErros(lido.erros);
      focar(lido.erros.opcao ? "opcao" : lido.erros.motivo ? "motivo" : "evidencia");
      return;
    }
    setErros({});
    setOpcao(opcao || undefined); // Recarregar depois de um conflito não troca a escolha.
    void executar({ type: "enviar" }, (signal) =>
      registrar(alvo, caso.casoId, { resultadoId, revisaoEsperada: caso.revisao, ...lido.registro }, signal));
  }

  // Entre o filete de baixo dos valores e as listas: só um filete de borda a borda, sem caixa própria.
  return <section aria-labelledby="tratativa-heading" aria-busy={ocupado || undefined}
    className="-mx-gutter grid grid-cols-[minmax(0,1fr)] gap-3 border-b border-regua px-gutter pb-4">
    <div className="flex flex-wrap items-center gap-2">
      <h3 id="tratativa-heading" className="m-0 text-sm font-semibold">Tratativa</h3>
      {caso && <Badge><span className="sr-only">Situação da tratativa: </span>{SITUACAO_LABEL[caso.situacao]}</Badge>}
    </div>
    {!caso && fase === "lendo" && <LoadingState label="Carregando a tratativa" lines={2} />}
    {caso && <Historico caso={caso} runId={runId} />}
    {caso?.valoresDiferentesDoAceite && <Alert tone="warning">{TEXTO_VALORES_DIFERENTES}</Alert>}
    <span role="status" className="sr-only">{fase === "enviando" ? "Registrando" : ""}</span>
    <div ref={mensagem} tabIndex={-1} className="empty:hidden">
      {aviso?.kind === "registrado" && <Alert tone="success">
        {caso?.situacao === "ACEITA" ? TEXTO_ACEITA : "Registro gravado. O valor calculado não muda."}
      </Alert>}
      {aviso?.kind === "recarregado" && <Alert tone="info">Histórico recarregado. Confira antes de enviar.</Alert>}
      {aviso?.kind === "jaGravado" && <Alert tone="success">Seu registro já está no histórico.</Alert>}
      {aviso?.kind === "conflito" && <Alert tone="warning" bodyClassName="grid justify-items-start gap-2">
        {TEXTO_CONFLITO}
        <Button variant="outline" size="sm" aria-disabled={ocupado || undefined} onClick={() => { if (!ocupado) void carregar(); }}>
          {fase === "lendo" ? "Recarregando" : "Recarregar histórico"}
        </Button>
      </Alert>}
      {aviso?.kind === "leitura" && <ErrorState embedded className="-mx-gutter" title="Não foi possível carregar a tratativa" error={aviso.error}
        onRetry={() => { if (!ocupado) void carregar(); }} />}
      {aviso?.kind === "envio" && (aviso.restrita
        ? <RestrictedState title="Registro não permitido para o seu perfil">
          Seu acesso não permite registrar nesta empresa. Peça acesso de Operação a um administrador.
        </RestrictedState>
        : <ErrorState embedded className="-mx-gutter" title="Não foi possível registrar" error={aviso.error}
          onRetry={aviso.repetir ? () => form.current?.requestSubmit() : undefined} />)}
    </div>
    {caso?.bloqueio && <p className="m-0 text-[13px] text-muted-foreground">{BLOQUEIO_TEXTO[caso.bloqueio]}</p>}
    {opcoes.length > 0 && <form ref={form} noValidate onSubmit={enviar} aria-label="Registrar tratativa"
      className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <Field label="O que registrar" error={erros.opcao}>
        {(props) => <Select {...props} name="opcao" required aria-disabled={ocupado || undefined} className="sm:max-w-xs" value={opcao}
          onChange={(event) => { if (!ocupado) setOpcao(event.target.value as Opcao); setErros({}); }}>
          {opcao === "" && <option value="" disabled>Escolha uma opção</option>}
          {opcoes.map((valor) => <option key={valor} value={valor}>{OPCOES[valor].label}</option>)}
        </Select>}
      </Field>
      <Field label={OPCOES[opcao || "EM_ANALISE"].campo} hint="Obrigatório, até 500 caracteres. O registro não pode ser alterado depois." error={erros.motivo}>
        {(props) => <Textarea {...props} name="motivo" required readOnly={ocupado} value={motivo}
          onChange={(event) => { setMotivo(event.target.value); setErros((atual) => ({ ...atual, motivo: undefined })); }} />}
      </Field>
      <Field label="Referência da evidência" hint={`${opcao === "PROPOSTA" ? "Obrigatória na proposta" : "Opcional"}. Número do chamado, e-mail ou documento onde está a prova.`} error={erros.evidencia}>
        {(props) => <Input {...props} name="evidencia" required={opcao === "PROPOSTA"} autoComplete="off" readOnly={ocupado} value={evidencia}
          onChange={(event) => { setEvidencia(event.target.value); setErros((atual) => ({ ...atual, evidencia: undefined })); }} />}
      </Field>
      <div><Button type="submit" aria-disabled={ocupado || undefined}>{fase === "enviando" ? "Registrando" : "Registrar"}</Button></div>
    </form>}
  </section>;
}

/** Do primeiro ao último registro. Os valores são os do resultado que a pessoa via ao registrar. */
function Historico({ caso, runId }: { caso: Caso; runId: string }) {
  if (caso.eventos.length === 0) return <p className="m-0 text-[13px] text-muted-foreground">Nenhum registro para este documento.</p>;
  return <ol aria-label="Histórico da tratativa" className="m-0 list-none divide-y divide-regua p-0 text-sm">
    {caso.eventos.map((evento) => <li key={evento.revisao} className="grid grid-cols-[minmax(0,1fr)] gap-1 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="font-semibold">{SITUACAO_LABEL[evento.situacao]}</span>
        <span className="text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
          {evento.autorNome}, <time dateTime={evento.ocorridoEm} className="tabular">{formatInstant(evento.ocorridoEm)}</time>
        </span>
      </div>
      <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {evento.tipo !== "ANALISE" && <span className="text-muted-foreground">{OPCOES[evento.tipo].campo}: </span>}{evento.motivo}</p>
      {evento.evidencia !== null && <p className="m-0 whitespace-pre-wrap text-[13px] [overflow-wrap:anywhere]">
        <span className="text-muted-foreground">Referência da evidência: </span>{evento.evidencia}</p>}
      <p className="m-0 text-[13px] text-muted-foreground tabular">
        Receita <span className="whitespace-nowrap">{formatMoney(evento.rfb)}</span>, SAP{" "}
        <span className="whitespace-nowrap">{formatMoney(evento.sap)}</span>, SAP − Receita{" "}
        <span className="whitespace-nowrap">{formatSignedMoney(evento.delta)}</span>
        {evento.runId !== runId && ". Registrado em outra execução."}
      </p>
    </li>)}
  </ol>;
}
