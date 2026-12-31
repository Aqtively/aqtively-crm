-- Aqtively CRM — AI Coach: skill certifications (one earned badge per agent and skill).

CREATE TABLE coach_certifications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  skill TEXT NOT NULL,
  session_id TEXT NOT NULL,
  score INTEGER NOT NULL DEFAULT 0,
  overall INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX ux_coach_certifications_skill ON coach_certifications (tenant_id, user_id, skill);
CREATE INDEX ix_coach_certifications_user ON coach_certifications (tenant_id, user_id, created_at DESC);
