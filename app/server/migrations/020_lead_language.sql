-- Callback language for prospecting: English (en) or Spanish (es).
-- Imported leads get the language chosen on upload, or the CSV Language column when present.
ALTER TABLE leads ADD COLUMN language TEXT NOT NULL DEFAULT 'en';
CREATE INDEX IF NOT EXISTS idx_leads_language ON leads (tenant_id, language);
