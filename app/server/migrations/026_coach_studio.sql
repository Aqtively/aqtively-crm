-- AI Coach Studio: saved custom scenarios (with generated prospect profiles).

CREATE TABLE coach_scenarios (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  scenario TEXT NOT NULL,
  difficulty TEXT,
  persona TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_coach_scenarios_user ON coach_scenarios (tenant_id, user_id, created_at DESC);
