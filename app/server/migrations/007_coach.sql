-- Aqtively CRM — AI Coach: saved practice sessions, scores and progress.

CREATE TABLE coach_sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  source TEXT NOT NULL DEFAULT 'transcript',
  scenario TEXT,
  difficulty TEXT,
  score INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  strengths TEXT,
  improvements TEXT,
  rubric TEXT,
  compliance_flags TEXT,
  missed_opportunities TEXT,
  better_response TEXT,
  next_drill TEXT,
  next_scenario TEXT,
  model_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_coach_sessions_user ON coach_sessions (tenant_id, user_id, created_at DESC);
