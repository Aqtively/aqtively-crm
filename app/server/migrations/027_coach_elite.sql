-- Aqtively CRM — AI Coach Studio elite upgrade: saved transcripts for replay, saved coaching plans.

ALTER TABLE coach_sessions ADD COLUMN transcript TEXT;

CREATE TABLE coach_plans (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  language TEXT,
  plan TEXT NOT NULL,
  model_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_coach_plans_user ON coach_plans (tenant_id, user_id, created_at DESC);
