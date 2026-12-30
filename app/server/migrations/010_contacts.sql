-- Aqtively CRM — residential vs business contact model.

CREATE TABLE companies (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  phone_e164 TEXT,
  email_normalized TEXT,
  address_line1 TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  industry TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_companies_tenant_name ON companies (tenant_id, name);

-- A person is always the human contact. "contact_type" says if the lead is a
-- household (residential) or a company contact (business). Address and company
-- link live on the linked household / company record.
ALTER TABLE persons ADD COLUMN contact_type TEXT NOT NULL DEFAULT 'residential';
ALTER TABLE persons ADD COLUMN company_id TEXT REFERENCES companies(id) ON DELETE SET NULL;
ALTER TABLE persons ADD COLUMN job_title TEXT;
ALTER TABLE persons ADD COLUMN phone_type TEXT NOT NULL DEFAULT 'mobile';
ALTER TABLE persons ADD COLUMN dnc INTEGER NOT NULL DEFAULT 0;
CREATE INDEX ix_persons_company ON persons (company_id);
CREATE INDEX ix_persons_household ON persons (household_id);
