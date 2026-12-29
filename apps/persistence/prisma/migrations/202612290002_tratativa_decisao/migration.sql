-- SPEC 04D-2 (ADR 022, AT-13) · proposta de justificativa, aceite por outra pessoa e reabertura. Sem tabela nem coluna nova
-- e sem mudar linha: os registros da 04D-1 são todos ANALISE e seguem válidos. Um CHECK de par tipo/situação substitui os
-- dois antigos, e um gatilho repete no banco a tabela de transições da API (cbs.tratativas) e a regra de que quem propôs
-- não aceita. O vínculo de quem aceita e os valores citados só a API confere.
-- Rollback manual: apps/persistence/test/fixtures/rollback-0027.sql (aborta se houver registro fora de ANALISE).

ALTER TABLE "TratativaEvento"
    DROP CONSTRAINT "TratativaEvento_tipo_check",
    DROP CONSTRAINT "TratativaEvento_situacao_check",
    ADD CONSTRAINT "TratativaEvento_tipo_situacao_check" CHECK (
        ("tipo" = 'ANALISE' AND "situacao" IN ('EM_ANALISE', 'AGUARDANDO'))
        OR ("tipo" = 'PROPOSTA' AND "situacao" = 'PROPOSTA' AND "evidencia" IS NOT NULL)
        OR ("tipo" = 'ACEITE' AND "situacao" = 'ACEITA')
        OR ("tipo" = 'REABERTURA' AND "situacao" = 'EM_ANALISE'));

CREATE FUNCTION cbs_tratativa_transicao() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    anterior RECORD;
    permitidos TEXT[];
BEGIN
    SELECT "situacao", "autorId" INTO anterior FROM "TratativaEvento"
        WHERE "casoId" = NEW."casoId" ORDER BY "revisao" DESC LIMIT 1;
    permitidos := CASE anterior."situacao"
        WHEN 'PROPOSTA' THEN ARRAY['ANALISE', 'ACEITE']
        WHEN 'ACEITA' THEN ARRAY['REABERTURA']
        ELSE ARRAY['ANALISE', 'PROPOSTA'] END;
    IF NOT NEW."tipo" = ANY (permitidos) THEN
        RAISE EXCEPTION 'TratativaEvento com transição não permitida' USING ERRCODE = '55000';
    END IF;
    -- ACEITE só vem depois de PROPOSTA, então o registro anterior é o da proposta.
    IF NEW."tipo" = 'ACEITE' AND NEW."autorId" = anterior."autorId" THEN
        RAISE EXCEPTION 'TratativaEvento: o aceite precisa ser de outra pessoa' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;

-- Gatilhos do mesmo momento disparam em ordem de nome: este vem depois de "TratativaEvento_revisao".
CREATE TRIGGER "TratativaEvento_transicao" BEFORE INSERT ON "TratativaEvento"
    FOR EACH ROW EXECUTE FUNCTION cbs_tratativa_transicao();
