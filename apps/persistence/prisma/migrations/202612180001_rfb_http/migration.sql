-- SPEC 06G · código HTTP da última resposta da Receita e motivo fechado em cada evento ("RfbEvent").
-- Aditiva: duas colunas anuláveis, sem backfill (eventos anteriores ficam nulos e a tela mostra "HTTP não
-- registrado"). Só um inteiro 100..599 e um código da lista fechada (mesma lista em src/rfbEvents.ts, cbs/rfb_http.py e
-- no schema da tela); nunca corpo, cabeçalho, URL, token, raiz, CNPJ ou tíquete. O gatilho append-only da 0016 continua
-- valendo (ALTER TABLE ... ADD COLUMN não dispara UPDATE).
-- Rollback manual: apps/persistence/test/fixtures/rollback-0017.sql (antes do rollback-0016).

-- AlterTable
ALTER TABLE "RfbEvent" ADD COLUMN "httpStatus" SMALLINT,
    ADD COLUMN "motivo" VARCHAR(32);

ALTER TABLE "RfbEvent" ADD CONSTRAINT "RfbEvent_http_status_check"
    CHECK ("httpStatus" IS NULL OR "httpStatus" BETWEEN 100 AND 599);
ALTER TABLE "RfbEvent" ADD CONSTRAINT "RfbEvent_motivo_check"
    CHECK ("motivo" IS NULL OR "motivo" IN ('TIMEOUT', 'TRANSPORTE', 'RESPOSTA_INVALIDA', 'HTTP_INESPERADO',
        'SEM_TIQUETE', 'SITUACAO_DESCONHECIDA', 'TICKET_CONFLICT', 'REIVINDICADA', 'OBJETO_HTTP'));
