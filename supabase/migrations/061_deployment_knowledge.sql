-- ============================================================================
-- 061: URL-install knowledge for one widget deployment
-- ============================================================================
-- A widget deployment starts from its agent template, then acquires sources
-- of its own. Ready and blocked are first-class indexing states. A blocked
-- row stores no embedding model. Candidate answers live on this deployment
-- until a person approves them.
-- ============================================================================

ALTER TABLE kb_sources DROP CONSTRAINT IF EXISTS kb_sources_indexing_status_check;
ALTER TABLE kb_sources ADD CONSTRAINT kb_sources_indexing_status_check
    CHECK (indexing_status IN (
        'pending', 'indexing', 'indexed', 'failed', 'degraded', 'ready', 'blocked'
    ));

ALTER TABLE kb_sources ALTER COLUMN embedding_model DROP NOT NULL;
ALTER TABLE kb_sources ALTER COLUMN embedding_model DROP DEFAULT;

CREATE TABLE IF NOT EXISTS deployment_qa_pairs (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    deployment_id UUID NOT NULL REFERENCES widget_deployments(id) ON DELETE CASCADE,
    source_id     UUID NOT NULL REFERENCES kb_sources(id) ON DELETE CASCADE,
    question      TEXT NOT NULL,
    answer        TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_deployment_qa_scope
    ON deployment_qa_pairs (deployment_id, status);

DROP TRIGGER IF EXISTS trigger_deployment_qa_pairs_updated_at ON deployment_qa_pairs;
CREATE TRIGGER trigger_deployment_qa_pairs_updated_at
    BEFORE UPDATE ON deployment_qa_pairs
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE deployment_qa_pairs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "deployment_qa_owner_read" ON deployment_qa_pairs;
CREATE POLICY "deployment_qa_owner_read" ON deployment_qa_pairs
    FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "deployment_qa_service" ON deployment_qa_pairs;
CREATE POLICY "deployment_qa_service" ON deployment_qa_pairs
    FOR ALL USING (auth.role() = 'service_role')
    WITH CHECK (auth.role() = 'service_role');

COMMENT ON TABLE deployment_qa_pairs IS
'Candidate and approved answers for one widget deployment. Pending rows stay out of the live prompt.';
