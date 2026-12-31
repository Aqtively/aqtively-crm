-- All-product carrier guide: fully underwritten plans and the proof each plan needs.
-- Underwriting now holds 'guaranteed', 'simplified' or 'full'.
-- requirements holds a JSON array of requirement keys (exam, labs, aps, tax_returns, ...).
ALTER TABLE carriers ADD COLUMN requirements TEXT NOT NULL DEFAULT '[]';
