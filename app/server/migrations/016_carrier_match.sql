-- Aqtively CRM — carrier match mini app on the lead record.
-- carriers holds the agency's carrier rules (starter set is added on first use; owner/admin can edit).
-- lead_qualifications keeps the latest saved answers and match result for one lead.

CREATE TABLE carriers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  plan TEXT,
  underwriting TEXT NOT NULL DEFAULT 'simplified',
  products TEXT NOT NULL DEFAULT '["final_expense"]',
  min_age INTEGER NOT NULL DEFAULT 18,
  max_age INTEGER NOT NULL DEFAULT 85,
  min_coverage INTEGER NOT NULL DEFAULT 0,
  max_coverage INTEGER NOT NULL DEFAULT 0,
  senior_age INTEGER,
  senior_max_coverage INTEGER,
  tobacco TEXT NOT NULL DEFAULT 'accepted',
  excluded_states TEXT NOT NULL DEFAULT '[]',
  max_bmi REAL,
  rules TEXT NOT NULL DEFAULT '{}',
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_carriers_tenant ON carriers (tenant_id, created_at);

CREATE TABLE lead_qualifications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  answers TEXT NOT NULL,
  result TEXT NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX ux_lead_qualifications_lead ON lead_qualifications (tenant_id, lead_id);
