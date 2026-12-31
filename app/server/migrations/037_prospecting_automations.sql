-- Aqtively CRM — prospecting automations (all off until the owner turns them on).

-- One row per tenant and automation key: switch, settings, who changed it last.
CREATE TABLE automation_settings (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  key TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  config TEXT NOT NULL DEFAULT '{}',
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (tenant_id, key)
);

-- What each automation did, when, and for which lead or business. Also used for dedupe.
CREATE TABLE automation_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('done', 'skipped', 'failed')),
  entity_type TEXT,
  entity_id TEXT,
  summary TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_automation_runs_tenant_key ON automation_runs (tenant_id, key, created_at DESC);
CREATE INDEX ix_automation_runs_entity ON automation_runs (tenant_id, key, entity_id);

-- Follow-up tasks the CRM creates for agents (and the agent can close).
CREATE TABLE lead_tasks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  notes TEXT,
  due_at TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dismissed')),
  source TEXT NOT NULL DEFAULT 'automation',
  automation_key TEXT,
  assigned_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT
);
CREATE INDEX ix_lead_tasks_lead ON lead_tasks (tenant_id, lead_id, status);
CREATE INDEX ix_lead_tasks_open ON lead_tasks (tenant_id, status, due_at);

-- Hot leads get priority = 1, so the dial queue puts them first.
ALTER TABLE leads ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;

-- Allow push alerts for hot leads and new business assessments (delivered with the
-- user's "new leads" switch, which is off until they turn notifications on).
CREATE TABLE push_outbox_new (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('new_lead', 'new_message', 'hot_lead', 'assessment')),
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'skipped', 'failed')),
  sent_count INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  processed_at TEXT
);
INSERT INTO push_outbox_new (id, tenant_id, kind, payload, status, sent_count, error, created_at, processed_at)
  SELECT id, tenant_id, kind, payload, status, sent_count, error, created_at, processed_at FROM push_outbox;
DROP TABLE push_outbox;
ALTER TABLE push_outbox_new RENAME TO push_outbox;
CREATE INDEX ix_push_outbox_pending ON push_outbox (status, created_at);
