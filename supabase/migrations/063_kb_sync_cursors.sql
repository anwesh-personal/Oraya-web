-- ============================================================================
-- 063: Per-deployment knowledge sync cursor
-- ============================================================================
-- One row per widget deployment. `files` is the set of paths already indexed,
-- keyed by content checksum. The chat route does not read this table.
-- A push webhook is not attached here. A server job writes the row.
-- ============================================================================

CREATE TABLE IF NOT EXISTS kb_sync_cursors (
    deployment_id UUID PRIMARY KEY REFERENCES widget_deployments(id) ON DELETE CASCADE,
    user_id       UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    head_sha      TEXT,
    files         JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE kb_sync_cursors ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "kb_sync_cursors_service" ON kb_sync_cursors;
CREATE POLICY "kb_sync_cursors_service" ON kb_sync_cursors
    FOR ALL USING (auth.role() = 'service_role')
    WITH CHECK (auth.role() = 'service_role');

DROP TRIGGER IF EXISTS trigger_kb_sync_cursors_updated_at ON kb_sync_cursors;
CREATE TRIGGER trigger_kb_sync_cursors_updated_at
    BEFORE UPDATE ON kb_sync_cursors
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE kb_sync_cursors IS
'Checksum cursor for one deployment. Paths here have been indexed. The embed chat route does not read this table.';
