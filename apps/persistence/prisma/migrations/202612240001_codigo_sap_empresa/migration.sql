-- SPEC 03C F2 (ADR 021 D3) · código SAP de 4 caracteres por raiz do CNPJ (matriz), válido para todas as filiais.
-- Aditiva: uma tabela nova e vazia; "Company" não muda. Texto, para preservar zeros à esquerda. As duas unicidades
-- (código e raiz) resolvem a concorrência: um código por raiz e uma raiz por código.
-- Rollback manual: apps/persistence/test/fixtures/rollback-0022.sql (aborta se houver código cadastrado).

-- CreateTable
CREATE TABLE "SapCompanyCode" (
    "code" VARCHAR(4) NOT NULL,
    "baseCnpj" VARCHAR(8) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "SapCompanyCode_pkey" PRIMARY KEY ("code"),
    CONSTRAINT "SapCompanyCode_code_check" CHECK ("code" ~ '^[0-9A-Z]{4}$'),
    CONSTRAINT "SapCompanyCode_base_cnpj_check" CHECK ("baseCnpj" ~ '^[0-9A-Z]{8}$')
);

-- CreateIndex
CREATE UNIQUE INDEX "SapCompanyCode_baseCnpj_key" ON "SapCompanyCode"("baseCnpj");
