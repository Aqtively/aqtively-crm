-- Aqtively CRM — referrals: a lead can be referred by another lead (the referring contact).

ALTER TABLE leads ADD COLUMN referred_by_lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL;
CREATE INDEX ix_leads_referred_by ON leads (referred_by_lead_id);
