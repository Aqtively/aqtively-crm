-- AI Coach Phase 2: roleplay report fields, team scenarios and the objection trainer.

-- Objection categories and objections live in the coach config store: widen its kind check.
CREATE TABLE coach_config_items_new (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('prompt', 'scenario', 'script', 'rubric', 'compliance_rule', 'objection_category', 'objection', 'setting')),
  item_key TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  meta TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  published_version INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO coach_config_items_new (id, tenant_id, kind, item_key, title, body, meta, is_active, published_version, updated_by, updated_at, created_at)
  SELECT id, tenant_id, kind, item_key, title, body, meta, is_active, published_version, updated_by, updated_at, created_at FROM coach_config_items;
DROP TABLE coach_config_items;
ALTER TABLE coach_config_items_new RENAME TO coach_config_items;
CREATE UNIQUE INDEX ux_coach_config_items ON coach_config_items (tenant_id, kind, item_key);
CREATE INDEX ix_coach_config_items_tenant ON coach_config_items (tenant_id, kind);

ALTER TABLE coach_sessions ADD COLUMN missed_questions TEXT;
ALTER TABLE coach_sessions ADD COLUMN wrong_statements TEXT;
ALTER TABLE coach_sessions ADD COLUMN exercises TEXT;
ALTER TABLE coach_sessions ADD COLUMN closing_effectiveness TEXT;

ALTER TABLE coach_scenarios ADD COLUMN is_shared INTEGER NOT NULL DEFAULT 0;
ALTER TABLE coach_scenarios ADD COLUMN shared_at TEXT;

CREATE TABLE coach_objection_attempts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  objection_key TEXT NOT NULL,
  score INTEGER NOT NULL DEFAULT 0,
  passed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_coach_objection_attempts_user ON coach_objection_attempts (tenant_id, user_id, objection_key, created_at DESC);
