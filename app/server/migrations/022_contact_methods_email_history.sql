-- Extra contact methods (emails and phones with a label) and email history links.

ALTER TABLE person_identities ADD COLUMN label TEXT;
ALTER TABLE email_jobs ADD COLUMN lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL;
ALTER TABLE email_jobs ADD COLUMN person_id TEXT REFERENCES persons(id) ON DELETE SET NULL;
CREATE INDEX ix_email_jobs_tenant_lead ON email_jobs (tenant_id, lead_id, created_at DESC);
