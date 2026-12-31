-- Aqtively CRM — Business Protection step 2: business records, owners and key people, advisors,
-- and existing coverage. These tables hold the data the agent enters; the CRM never invents it.

CREATE TABLE businesses (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  dba TEXT,
  entity_type TEXT,
  industry TEXT,
  website TEXT,
  phone TEXT,
  email TEXT,
  address_line1 TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  years_open INTEGER,
  employees INTEGER,
  annual_revenue REAL,
  net_profit REAL,
  total_debt REAL,
  business_value REAL,
  valuation_source TEXT,
  buy_sell_status TEXT NOT NULL DEFAULT 'none' CHECK (buy_sell_status IN ('none', 'informal', 'funded', 'review')),
  stage TEXT NOT NULL DEFAULT 'lead' CHECK (stage IN ('lead', 'assessment', 'design', 'presented', 'application', 'underwriting', 'placed', 'renewal')),
  lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_businesses_tenant ON businesses (tenant_id, updated_at DESC);
CREATE INDEX ix_businesses_tenant_stage ON businesses (tenant_id, stage);

CREATE TABLE business_people (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  person_id TEXT REFERENCES persons(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  role TEXT,
  ownership_pct REAL,
  is_key_person INTEGER NOT NULL DEFAULT 0,
  phone TEXT,
  email TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_business_people_business ON business_people (business_id);
CREATE INDEX ix_business_people_person ON business_people (person_id);
CREATE INDEX ix_business_people_tenant ON business_people (tenant_id);

CREATE TABLE business_advisors (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('cpa', 'attorney', 'other')),
  name TEXT NOT NULL,
  firm TEXT,
  phone TEXT,
  email TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_business_advisors_business ON business_advisors (business_id);
CREATE INDEX ix_business_advisors_tenant ON business_advisors (tenant_id);

CREATE TABLE business_coverage (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  subject_type TEXT NOT NULL DEFAULT 'business' CHECK (subject_type IN ('business', 'person')),
  subject_person_id TEXT REFERENCES business_people(id) ON DELETE SET NULL,
  carrier TEXT,
  product TEXT,
  coverage_amount REAL,
  monthly_premium REAL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_business_coverage_business ON business_coverage (business_id);
CREATE INDEX ix_business_coverage_tenant ON business_coverage (tenant_id);
