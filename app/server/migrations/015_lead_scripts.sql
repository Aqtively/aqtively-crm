-- Aqtively CRM — call scripts kept on each lead.
-- A script is typed or pasted text, or loaded from an uploaded text or .docx file.
-- Scripts belong to one lead and can be renamed by any user.

CREATE TABLE lead_scripts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  content TEXT NOT NULL,
  source_filename TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_lead_scripts_lead ON lead_scripts (tenant_id, lead_id, created_at);
