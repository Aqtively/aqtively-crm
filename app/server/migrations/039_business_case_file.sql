-- Aqtively CRM — Business Protection step 5: case file, document vault and AI coach briefs.
-- Documents belong to one business record. The agent uploads them; the CRM stores the
-- file and never reads or changes the content. The business detail lists metadata only.

CREATE TABLE business_documents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('financial', 'legal', 'carrier', 'identity', 'other')),
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  data_base64 TEXT NOT NULL,
  notes TEXT,
  uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_business_documents_business ON business_documents (business_id, created_at DESC);
CREATE INDEX ix_business_documents_tenant ON business_documents (tenant_id);

CREATE TABLE business_coach_briefs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  brief TEXT NOT NULL,
  model_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_business_coach_briefs_business ON business_coach_briefs (business_id, created_at DESC);
CREATE INDEX ix_business_coach_briefs_tenant ON business_coach_briefs (tenant_id);
