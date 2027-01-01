-- Aqtively CRM — Growth reliability: real workflow waits, delayed review sends,
-- and duplicate-safe workflow review requests.

ALTER TABLE review_requests ADD COLUMN scheduled_for TEXT;
ALTER TABLE review_requests ADD COLUMN source_key TEXT;
ALTER TABLE review_requests ADD COLUMN send_error TEXT;
CREATE UNIQUE INDEX ix_review_requests_source_key ON review_requests (tenant_id, source_key) WHERE source_key IS NOT NULL;
CREATE INDEX ix_review_requests_due ON review_requests (status, scheduled_for);

-- One row per lead moving through a workflow. Steps run in order. A wait step saves the next run time.
CREATE TABLE workflow_enrollments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done', 'failed', 'cancelled')),
  next_step_index INTEGER NOT NULL DEFAULT 0,
  next_run_at TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX ix_workflow_enrollments_unique ON workflow_enrollments (tenant_id, workflow_id, lead_id);
CREATE INDEX ix_workflow_enrollments_due ON workflow_enrollments (status, next_run_at);
