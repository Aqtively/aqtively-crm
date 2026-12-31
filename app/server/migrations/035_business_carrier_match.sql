-- Aqtively CRM — Business Protection step 4: business carrier match and requirement checklist.
-- A match stores one saved set of answers for an insured person (or the business) and the
-- carrier match result from the carrier guide at that time. Choosing a carrier stores a
-- snapshot and builds a checklist from the carrier's requirements. The CRM never invents a
-- carrier, a rate or a requirement; all of it comes from the agency carrier guide.

CREATE TABLE business_matches (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  person_id TEXT REFERENCES business_people(id) ON DELETE SET NULL,
  person_name TEXT,
  product TEXT NOT NULL,
  answers TEXT NOT NULL,
  result TEXT NOT NULL,
  chosen_carrier_id TEXT,
  chosen_carrier_name TEXT,
  chosen_carrier_plan TEXT,
  chosen_carrier_underwriting TEXT,
  chosen_carrier_eapp_url TEXT,
  chosen_at TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_business_matches_business ON business_matches (business_id, created_at DESC);
CREATE INDEX ix_business_matches_tenant ON business_matches (tenant_id);

CREATE TABLE business_match_requirements (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  match_id TEXT NOT NULL REFERENCES business_matches(id) ON DELETE CASCADE,
  requirement_key TEXT,
  label TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'requested', 'received', 'not_needed')),
  notes TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_business_match_requirements_match ON business_match_requirements (match_id, sort_order);
CREATE INDEX ix_business_match_requirements_business ON business_match_requirements (business_id);
CREATE INDEX ix_business_match_requirements_tenant ON business_match_requirements (tenant_id);
