-- Aqtively CRM — Business Protection step 3: the 12-question Business Dependency Assessment.
-- One current assessment per business. Answers and computed results are stored as JSON.
-- The results are estimates from the entered numbers. The CRM never invents a valuation or a rate.

CREATE TABLE business_assessments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  business_id TEXT NOT NULL UNIQUE REFERENCES businesses(id) ON DELETE CASCADE,
  answers TEXT NOT NULL,
  results TEXT NOT NULL,
  readiness_score INTEGER NOT NULL,
  readiness_band TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'crm' CHECK (source IN ('crm', 'website')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_business_assessments_tenant ON business_assessments (tenant_id, updated_at DESC);
CREATE INDEX ix_business_assessments_business ON business_assessments (business_id);
