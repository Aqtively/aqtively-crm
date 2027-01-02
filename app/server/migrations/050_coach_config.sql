-- AI Coach control center: editable prompts, scenarios, scripts, scoring rubric,
-- compliance rules and settings, with draft, publish, rollback and version history.

CREATE TABLE coach_config_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('prompt', 'scenario', 'script', 'rubric', 'compliance_rule', 'setting')),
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
CREATE UNIQUE INDEX ux_coach_config_items ON coach_config_items (tenant_id, kind, item_key);
CREATE INDEX ix_coach_config_items_tenant ON coach_config_items (tenant_id, kind);

CREATE TABLE coach_config_versions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL,
  item_key TEXT NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  meta TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'archived')),
  note TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  published_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  published_at TEXT
);
CREATE UNIQUE INDEX ux_coach_config_versions ON coach_config_versions (tenant_id, kind, item_key, version);
CREATE INDEX ix_coach_config_versions ON coach_config_versions (tenant_id, kind, item_key, version DESC);
