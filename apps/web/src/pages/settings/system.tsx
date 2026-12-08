import type { ReactNode } from "react";
import { Check, Minus } from "lucide-react";
import { z } from "zod";
import { ErrorState, LoadingState, PendingList } from "@/components/states";
import { Badge, Panel } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiError, roleLabel } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { CAPABILITIES, CAPABILITY_LABEL, can, type Role } from "@/lib/permissions";
import { useResource } from "@/lib/use-resource";
import { SettingsLayout } from "./layout";

const healthSchema = z.object({ status: z.string(), mode: z.string().optional() });
const readySchema = z.object({ status: z.string() });
const ROLES: Role[] = ["ADMIN", "OPERADOR"];
const MODE_LABEL: Record<string, string> = { demo: "Demonstração (dados sintéticos)" };

function Row({ term, children }: { term: string; children: ReactNode }) {
  return <div className="grid gap-1 border-b border-regua px-gutter py-2.5 last:border-b-0 sm:grid-cols-[12rem_1fr]">
    <dt className="text-[13px] text-muted-foreground">{term}</dt><dd className="m-0 text-sm">{children}</dd>
  </div>;
}

export default function SystemPage() {
  const { session } = useAuth();
  const health = useResource((signal) => api("GET", "/health", healthSchema, undefined, signal), []);
  // 503 em /ready é uma resposta válida ("indisponível"), não erro de tela.
  const ready = useResource((signal) => api("GET", "/ready", readySchema, undefined, signal)
    .catch((failure: unknown) => {
      if (failure instanceof ApiError && failure.status === 503) return { status: "unavailable" };
      throw failure;
    }), []);
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return <SettingsLayout title="Sistema" description="Estado dos serviços desta instalação, sessão atual e capacidades por perfil.">
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-2">
      <Panel title="Serviços" headingId="servicos-heading" bodyClassName="p-0"
        actions={<button type="button" className="text-[13px] font-medium text-brand underline underline-offset-4" onClick={() => { health.retry(); ready.retry(); }}>Atualizar</button>}>
        {(health.loading || ready.loading) && !(health.data && ready.data) && <LoadingState label="Consultando serviços" className="p-gutter" />}
        {health.error && <ErrorState title="API sem resposta" error={health.error} onRetry={health.retry} embedded />}
        {ready.error && <ErrorState title="Prontidão sem resposta" error={ready.error} onRetry={ready.retry} embedded />}
        {health.data && ready.data && <dl className="m-0">
          <Row term="API">{health.data.status === "ok" ? <Badge tone="success">Operando</Badge> : <Badge tone="danger">Falha</Badge>}</Row>
          <Row term="Prontidão (banco e migrações)">
            {ready.data.status === "ready" ? <Badge tone="success">Pronto</Badge> : <Badge tone="danger">Indisponível</Badge>}
          </Row>
          <Row term="Modo">{health.data.mode ? (MODE_LABEL[health.data.mode] ?? health.data.mode) : "Não informado"}</Row>
        </dl>}
      </Panel>
      <Panel title="Sessão" headingId="sessao-heading" bodyClassName="p-0">
        {session.status === "authenticated" && <dl className="m-0">
          <Row term="Usuário">{session.user.name}</Row>
          <Row term="E-mail"><span className="break-all">{session.user.email}</span></Row>
          <Row term="Perfil">{roleLabel[session.user.role]}</Row>
          <Row term="Fuso das datas">America/Sao_Paulo{browserZone && browserZone !== "America/Sao_Paulo" ? ` (navegador: ${browserZone})` : ""}</Row>
        </dl>}
      </Panel>
    </div>
    <Panel title="Capacidades por perfil" headingId="capacidades-heading" bodyClassName="p-0"
      description="Conveniência da interface. O servidor continua sendo a autoridade e recusa o que o perfil não permite.">
      <div className="overflow-x-auto rounded-b-[calc(var(--radius-surface)-1px)]" tabIndex={0} role="region" aria-label="Matriz de capacidades por perfil">
        <Table className="min-w-[520px]">
          <TableHeader><TableRow className="hover:bg-transparent">
            <TableHead scope="col" className="pl-4 sm:pl-5">Capacidade</TableHead>
            {ROLES.map((role) => <TableHead key={role} scope="col" className="text-center">{roleLabel[role]}</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>{CAPABILITIES.map((capability) => <TableRow key={capability}>
            <TableHead scope="row" className="h-auto bg-transparent pl-4 font-normal text-foreground sm:pl-5">{CAPABILITY_LABEL[capability]}</TableHead>
            {ROLES.map((role) => <TableCell key={role} className="text-center">
              {can(role, capability)
                ? <span className="inline-flex items-center gap-1 text-success"><Check size={14} aria-hidden />Sim</span>
                : <span className="inline-flex items-center gap-1 text-muted-foreground"><Minus size={14} aria-hidden />Não</span>}
            </TableCell>)}
          </TableRow>)}</TableBody>
        </Table>
      </div>
    </Panel>
    <PendingList title="Capacidades ainda não disponíveis" collapsible
      ids={["motor", "exportacao", "origem", "tratativas", "importacaoSap", "sincronizacao", "perfis", "acessoEmpresa", "edicaoUsuario", "edicaoEmpresa", "auditoria"]} />
  </SettingsLayout>;
}
