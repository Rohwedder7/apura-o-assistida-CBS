import { type FormEvent, useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { z } from "zod";
import { EmptyState, ErrorState, LoadingState, NoCompanyState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Alert, Panel } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/input";
import { formatRaiz } from "@/lib/acessos";
import { api, ApiError, companySchema } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { empresasDoEnvio, enviarArquivoSap, importacaoUrl, motivoSemEnvio, problemaDoArquivo } from "@/lib/importacao-sap";
import { can, semEmpresaLiberada } from "@/lib/permissions";
import { Link, navigate } from "@/lib/router";
import { useResource } from "@/lib/use-resource";

const linkClass = "font-medium underline underline-offset-4";

/** Escolha da empresa e do arquivo. A raiz fica na URL; o arquivo continua escolhido depois de uma recusa. */
export function EnvioPanel({ raiz, onEnviado }: { raiz?: string; onEnviado(importId: string): void }) {
  const { session } = useAuth();
  const user = session.status === "authenticated" ? session.user : undefined;
  const lista = useResource((signal) => api("GET", "/companies", z.array(companySchema), undefined, signal), []);
  const empresas = empresasDoEnvio(lista.data ?? []);
  // Com várias empresas nada vem escolhido: o arquivo é de uma só e a pessoa precisa dizer qual.
  const empresa = empresas.find((item) => item.raiz === raiz) ?? (raiz === undefined && empresas.length === 1 ? empresas[0] : undefined);
  const motivo = empresa && motivoSemEnvio(user?.acessos ?? [], empresa.raiz);
  const semCodigo = empresa !== undefined && !motivo && !empresa.codigo;

  const [arquivo, setArquivo] = useState<File>();
  const [problemas, setProblemas] = useState<{ empresa?: string; arquivo?: string }>({});
  const [enviando, setEnviando] = useState(false);
  const [falha, setFalha] = useState<ApiError>();
  const [reenvio, setReenvio] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => () => controller.current?.abort(), []);

  function limpar() { setFalha(undefined); setReenvio(false); }

  async function enviar() {
    if (enviando) return;
    limpar();
    const novos = { empresa: empresa ? undefined : "Escolha a empresa das notas.", arquivo: problemaDoArquivo(arquivo) };
    setProblemas(novos);
    if (!empresa || !arquivo || novos.arquivo) {
      formRef.current?.querySelector<HTMLElement>(empresa ? "input[type=file]" : "select")?.focus();
      return;
    }
    const abort = new AbortController();
    controller.current = abort;
    setEnviando(true);
    try {
      const criada = await enviarArquivoSap(empresa.raiz, arquivo, abort.signal);
      if (abort.signal.aborted) return;
      setReenvio(criada.reused);
      onEnviado(criada.importId);
      navigate(importacaoUrl(empresa.raiz, criada.importId));
    } catch (error) {
      if (abort.signal.aborted) return;
      setFalha(error instanceof ApiError ? error : new ApiError(0, "Falha ao enviar o arquivo."));
    } finally {
      if (!abort.signal.aborted) setEnviando(false);
    }
  }

  return <Panel title="Enviar arquivo preenchido" headingId="envio-heading" description="Um arquivo por empresa. O código SAP é da matriz e vale para as filiais.">
    {lista.loading && !lista.data && <LoadingState label="Carregando empresas" lines={2} />}
    {lista.error && <ErrorState error={lista.error} onRetry={lista.retry} />}
    {lista.data && empresas.length === 0 && (semEmpresaLiberada(user)
      ? <NoCompanyState>O envio só fica disponível para as empresas liberadas a você.</NoCompanyState>
      : <EmptyState title="Nenhuma empresa cadastrada" action={<Link to="/configuracoes/empresas" className="text-sm font-medium text-brand underline underline-offset-4">Ir para Empresas</Link>}>
        Cadastre a empresa e o código SAP dela antes de enviar o arquivo.
      </EmptyState>)}
    {empresas.length > 0 && <form ref={formRef} noValidate className="grid max-w-xl gap-4" onSubmit={(event: FormEvent) => { event.preventDefault(); void enviar(); }}>
      <Field label="Empresa" error={problemas.empresa}>
        {(props) => <Select {...props} required value={empresa?.raiz ?? ""} disabled={enviando} onChange={(event) => {
          limpar();
          setProblemas((atual) => ({ ...atual, empresa: undefined }));
          navigate(importacaoUrl(event.target.value), true);
        }}>
          {!empresa && <option value="" disabled>Escolha a empresa</option>}
          {empresas.map((item) => <option key={item.raiz} value={item.raiz}>
            {item.codigo ?? "Sem código"} · {item.nome} · {formatRaiz(item.raiz)}
          </option>)}
        </Select>}
      </Field>
      {motivo && <Alert tone="info">{motivo}</Alert>}
      {semCodigo && <Alert tone="warning">
        Esta empresa ainda não tem código SAP, e o arquivo precisa dele. {can(user?.role ?? "OPERADOR", "companies.sapCode")
          ? <>Cadastre em <Link to="/configuracoes/empresas" className={linkClass}>Empresas</Link>.</>
          : <>Peça o cadastro a um administrador. A situação aparece em <Link to="/configuracoes/empresas" className={linkClass}>Empresas</Link>.</>}
      </Alert>}
      {!motivo && !semCodigo && <>
        <Field label="Arquivo" error={problemas.arquivo} hint="Planilha .xlsx feita a partir do arquivo modelo, com até 25 MB.">
          {(props) => <Input {...props} type="file" required accept=".xlsx" disabled={enviando}
            className="h-auto py-1.5 file:mr-3 file:border-0 file:bg-transparent file:p-0 file:font-medium file:text-brand"
            onChange={(event) => {
              const escolhido = event.target.files?.[0];
              limpar();
              setArquivo(escolhido);
              setProblemas((atual) => ({ ...atual, arquivo: escolhido && problemaDoArquivo(escolhido) }));
            }} />}
        </Field>
        {arquivo && <p className="m-0 -mt-2 text-[13px] text-tinta-2">Arquivo escolhido: <span className="font-mono break-all">{arquivo.name}</span></p>}
        <div>
          <Button type="submit" aria-disabled={enviando || undefined}><Upload size={14} aria-hidden />{enviando ? "Enviando…" : "Enviar arquivo"}</Button>
        </div>
      </>}
    </form>}
    <div aria-live="polite" className="max-w-xl">
      {reenvio && <Alert tone="info" className="mt-4">Este arquivo já tinha sido enviado para esta empresa. A prévia abaixo é a do primeiro envio.</Alert>}
    </div>
    {falha && <ErrorState className="mt-4 max-w-xl" title="O arquivo não foi enviado" error={falha} onRetry={falha.retryable === false ? undefined : () => void enviar()} />}
  </Panel>;
}
