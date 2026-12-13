-- Member provider row stores the one model the member selected from a live list.
-- Also allow every provider the members AI screen can save.

ALTER TABLE user_ai_providers
    ADD COLUMN IF NOT EXISTS selected_model TEXT;

DO $$
DECLARE
    constraint_name text;
BEGIN
    SELECT con.conname INTO constraint_name
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'user_ai_providers'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%provider%';
    IF constraint_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE user_ai_providers DROP CONSTRAINT %I', constraint_name);
    END IF;
END $$;

ALTER TABLE user_ai_providers
    ADD CONSTRAINT user_ai_providers_provider_check
    CHECK (provider IN ('openai', 'anthropic', 'google', 'mistral', 'xai', 'custom', 'oraya'));

COMMENT ON COLUMN user_ai_providers.selected_model IS
    'Model id selected from a live provider response. Widgets send this id.';
