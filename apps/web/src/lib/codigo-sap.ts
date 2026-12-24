import { z } from "zod";
import { api, type Company, type Papel } from "./api.ts";
import { can, type Role } from "./permissions.ts";

/** SPEC 03C F2: código SAP de 4 caracteres por raiz do CNPJ. É texto: "0001" nunca vira 1. */
export const normalizarCodigoSap = (valor: string): string => valor.trim().toUpperCase();
export const codigoSapValido = (valor: string): boolean => /^[0-9A-Za-z]{4}$/.test(valor.trim());

const salvoSchema = z.object({ baseCnpj: z.string().regex(/^[0-9A-Z]{8}$/), sapCode: z.string().regex(/^[0-9A-Z]{4}$/) });
export type CodigoSapSalvo = z.infer<typeof salvoSchema>;

export const salvarCodigoSap = (companyId: string, codigo: string): Promise<CodigoSapSalvo> =>
  api("PUT", `/companies/${encodeURIComponent(companyId)}/sap-code`, salvoSchema, { code: codigo });

/** O código é da raiz: matriz e filiais mudam juntas na lista. */
export const aplicarCodigoSap = (empresas: Company[], salvo: CodigoSapSalvo): Company[] =>
  empresas.map((empresa) => (empresa.cnpj.slice(0, 8) === salvo.baseCnpj ? { ...empresa, sapCode: salvo.sapCode } : empresa));

/**
 * Por que a pessoa não pode alterar o código desta empresa; undefined = pode tentar (o servidor decide). Vínculo ausente
 * na sessão não bloqueia: a empresa recém-criada só aparece nos vínculos da sessão depois de recarregar.
 */
export function motivoSomenteLeitura(
  user: { role: Role; acessos: readonly { baseCnpj: string; papel: Papel }[] }, cnpj: string,
): string | undefined {
  if (!can(user.role, "companies.sapCode")) return "Só administradores alteram o código SAP.";
  const papel = user.acessos.find((acesso) => acesso.baseCnpj === cnpj.slice(0, 8))?.papel;
  return papel === "LEITURA" ? "Seu acesso a esta empresa é somente leitura." : undefined;
}
