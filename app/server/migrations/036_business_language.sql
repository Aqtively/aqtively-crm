-- Call language for each Business Protection record: English (en) or Spanish (es).
-- Existing records inherit the language of their linked lead when one exists.

ALTER TABLE businesses ADD COLUMN language TEXT NOT NULL DEFAULT 'en';
CREATE INDEX IF NOT EXISTS idx_businesses_language ON businesses (tenant_id, language);

UPDATE businesses
   SET language = coalesce(
     (SELECT l.language FROM leads l WHERE l.id = businesses.lead_id AND l.tenant_id = businesses.tenant_id),
     'en'
   )
 WHERE lead_id IS NOT NULL;
