-- Call scripts are now a shared library for the whole team (managed in Settings).
-- Each contact selects which library scripts to show on its record.
-- Existing per-lead scripts are copied into the library and stay selected on their lead.

ALTER TABLE lead_scripts RENAME TO lead_scripts_old;

CREATE TABLE call_scripts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  content TEXT NOT NULL,
  source_filename TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_call_scripts_tenant ON call_scripts (tenant_id, created_at);

INSERT INTO call_scripts (id, tenant_id, name, content, source_filename, created_by, created_at, updated_at)
  SELECT id, tenant_id, name, content, source_filename, created_by, created_at, updated_at FROM lead_scripts_old;

-- Links: which scripts are selected on which lead.
CREATE TABLE lead_scripts (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  script_id TEXT NOT NULL REFERENCES call_scripts(id) ON DELETE CASCADE,
  added_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (lead_id, script_id)
);

INSERT INTO lead_scripts (tenant_id, lead_id, script_id, added_by, added_at)
  SELECT tenant_id, lead_id, id, created_by, created_at FROM lead_scripts_old;

DROP TABLE lead_scripts_old;
CREATE INDEX ix_lead_scripts_lead ON lead_scripts (tenant_id, lead_id);
