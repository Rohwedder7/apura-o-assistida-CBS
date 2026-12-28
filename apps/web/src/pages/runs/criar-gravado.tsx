import { type FormEvent, useId, useRef, useState } from "react";
import { ErrorState, LoadingState, RestrictedState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Panel } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/input";
import { useAuth } from "@/lib/auth";
import {
  emCurso, type EnvioFalho, type EnvioGravado, type ErrosGravado, motivoSemExecucao, type PedidoGravado, recusa, tentativa, textoPronto,
  validarCampos,
} from "@/lib/execucao-gravada";
import { Link } from "@/lib/router";

/**
 * SPEC 04A-2b.3: cria o run de dados gravados. Campos, estados e recusas estão em lib/execucao-gravada.ts; aqui só a
 * disposição. `ocupado` vale para os dois painéis de criação: um envio por vez.
 */
export function CriarGravado({ raizInicial, envio, ocupado, onEnviar, onRepetir }: {
  raizInicial: string; envio: EnvioGravado; ocupado: boolean; onEnviar(pedido: PedidoGravado): void; onRepetir(falha: EnvioFalho): void;
}) {
  const { session } = useAuth();
  const [campos, setCampos] = useState({ raiz: raizInicial, pa: "", corte: "" });
  const [erros, setErros] = useState<ErrosGravado>({});
  const form = useRef<HTMLFormElement>(null);
  const motivoId = useId();
  const motivo = motivoSemExecucao(session.status === "authenticated" ? session.user.acessos : [], campos.raiz);
  const campo = (nome: keyof typeof campos) => form.current?.elements.namedItem(nome) as HTMLInputElement | null | undefined;

  function mudar(nome: keyof typeof campos, valor: string) {
    setCampos((atual) => ({ ...atual, [nome]: valor }));
    setErros((atual) => ({ ...atual, [nome]: undefined }));
  }

  function enviar(event: FormEvent) {
    event.preventDefault();
    if (ocupado || motivo) return;
    // Data pela metade chega como texto vazio; só o navegador sabe que há algo digitado.
    const resultado = validarCampos({ ...campos, corteIncompleto: campo("corte")?.validity.badInput ?? false });
    if ("erros" in resultado) {
      setErros(resultado.erros);
      campo(resultado.erros.raiz ? "raiz" : resultado.erros.pa ? "pa" : "corte")?.focus();
      return;
    }
    setErros({});
    onEnviar(resultado.pedido);
  }

  return <Panel title="Conciliar dados gravados" headingId="conciliar-gravados-heading"
    description="Ambiente Demonstração. Compara o débito apurado já gravado da Receita (simulador) com o SAP. Premissas provisórias, sem aprovação fiscal.">
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <form ref={form} noValidate onSubmit={enviar} className="grid grid-cols-[minmax(0,1fr)] gap-4">
        <Field label="Raiz do CNPJ" hint="8 caracteres da matriz." error={erros.raiz}>
          {(props) => <Input {...props} name="raiz" required maxLength={8} autoComplete="off" autoCapitalize="characters" spellCheck={false}
            className="font-mono" value={campos.raiz} onChange={(event) => mudar("raiz", event.target.value)} />}
        </Field>
        <Field label="Período de apuração (PA)" hint="Mês e ano, por exemplo 08/2026." error={erros.pa}>
          {(props) => <Input {...props} name="pa" required autoComplete="off" className="tabular"
            value={campos.pa} onChange={(event) => mudar("pa", event.target.value)} />}
        </Field>
        <Field label="Corte (opcional)" error={erros.corte}
          hint="Horário de Brasília (UTC−3). Em branco, vale o horário atual do servidor e cada envio registra uma execução nova.">
          {(props) => <Input {...props} name="corte" type="datetime-local" step={1} className="tabular"
            value={campos.corte} onChange={(event) => mudar("corte", event.target.value)} />}
        </Field>
        {motivo && <Alert tone="info" id={motivoId}>{motivo}</Alert>}
        <div>
          <Button type="submit" aria-disabled={ocupado || motivo !== undefined || undefined} aria-describedby={motivo && motivoId}>
            {emCurso(envio) ? "Criando" : "Criar execução"}
          </Button>
        </div>
      </form>
      {envio.kind === "cortando" && <LoadingState label="Lendo o horário do servidor" lines={2} />}
      {envio.kind === "enviando" && <LoadingState label="Conciliando os dados gravados" lines={2} />}
      {envio.kind === "falha" && <Falha falha={envio} onRepetir={onRepetir} />}
      {envio.kind === "pronto" && <Alert tone="success">{textoPronto(envio)}</Alert>}
    </div>
  </Panel>;
}

function Falha({ falha, onRepetir }: { falha: EnvioFalho; onRepetir(falha: EnvioFalho): void }) {
  const { titulo, erro, links, restrita, repetir } = recusa(falha);
  return <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
    {restrita
      ? <RestrictedState title={titulo}>
        {erro.message}
        {erro.correlationId && <span className="mt-1 block text-[13px] text-tinta-2">Protocolo para suporte: <code className="font-mono [overflow-wrap:anywhere]">{erro.correlationId}</code></span>}
      </RestrictedState>
      : <ErrorState title={titulo} error={erro} onRetry={repetir ? () => onRepetir(falha) : undefined} />}
    <p className="m-0 text-[13px] text-muted-foreground tabular">{tentativa(falha)}</p>
    {links.length > 0 && <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {links.map(({ to, rotulo }) => <Link key={to} to={to} className="font-medium text-brand underline underline-offset-4">{rotulo}</Link>)}
    </p>}
  </div>;
}
